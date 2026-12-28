"""Bake the tree cover and "below steep slopes" tiles used by map.html, for every zone in
data/nwac/zones.json. Only needs re-running if the zones or the cutoffs change (about half an hour).

  pip install numpy numba rasterio pillow
  python3 scripts/build_terrain.py [cache_dir]

Writes web-mercator tiles at zoom 13 (about 13 m per pixel), one small palette PNG each:
  data/terrain/trees/<x>/<y>.png  gray = percent of ground under trees over 5 m, in the TREES steps
  data/terrain/below/<x>/<y>.png  gray = up-angle in degrees to possible start terrain: 0, 20 or 25
  data/terrain/index.json         which tiles exist: {x: [[first y, last y], ...]}
Values are rounded DOWN to a step, so tree cover is never overstated.

Sources: AWS open terrain tiles (USGS 3DEP in this area); Meta / World Resources Institute
1 m global canopy height map (CC BY 4.0).
"""
import json, math, os, sys, time, urllib.request
from concurrent.futures import ThreadPoolExecutor
import numpy as np, rasterio
from numba import njit, prange
from PIL import Image

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
OUT = os.path.join(ROOT, 'data', 'terrain')
CACHE = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, '.cache')
Z, TREE_M = 13, 5
TREES = (0, 10, 25, 50, 70, 90)
BELOW = (0, 20, 25)
DEM = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{}/{}/{}.png'
CHM = '/vsicurl/https://dataforgood-fb-data.s3.amazonaws.com/forests/v1/alsgedi_global_v6_float/chm/{}.tif'

def zone_tiles():
    out, n = set(), 2 ** Z
    for zone in json.load(open(os.path.join(ROOT, 'data', 'nwac', 'zones.json'))):
        r = [((a + 180) / 360 * n, (1 - math.asinh(math.tan(math.radians(b))) / math.pi) / 2 * n) for a, b in zone['ring']]
        # inside test on an 8 x 8 grid per tile, plus every tile an edge passes through
        xs, ys = [p[0] for p in r], [p[1] for p in r]
        for x in range(int(min(xs)), int(max(xs)) + 1):
            for y in range(int(min(ys)), int(max(ys)) + 1):
                hit = False; px, py = x + .5, y + .5
                for (a, b), (e, d) in zip(r, r[1:]):
                    if (b > py) != (d > py) and px < (e - a) * (py - b) / (d - b) + a: hit = not hit
                if hit: out.add((x, y))
        for (a, b), (e, d) in zip(r, r[1:]):
            k = int(max(abs(e - a), abs(d - b)) * 50) + 1
            out |= {(int(a + (e - a) * i / k), int(b + (d - b) * i / k)) for i in range(k + 1)}
    return out

def dem_tile(xy):
    x, y = xy; f = os.path.join(CACHE, f'dem_{Z}_{x}_{y}.png')
    for attempt in range(4):
        try:
            if not os.path.exists(f):
                b = urllib.request.urlopen(DEM.format(Z, x, y), timeout=60).read()
                open(f + '.part', 'wb').write(b); os.replace(f + '.part', f)
            a = np.asarray(Image.open(f).convert('RGB')).astype(np.float32); break
        except Exception:
            if attempt == 3: raise
            time.sleep(2 ** attempt)
    return xy, a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768

def canopy_row(job):
    """Percent canopy for the 16 tiles (4096 px) in one tile row of a z9 source file."""
    qx, qy, ty = job; k = ''.join(str(((qx >> i) & 1) + 2 * ((qy >> i) & 1)) for i in range(8, -1, -1))
    f = os.path.join(CACHE, f'trees_{k}_{ty}.npy')
    if not os.path.exists(f):
        for attempt in range(4):
            try:
                with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN='EMPTY_DIR', GDAL_HTTP_MAX_RETRY=4, GDAL_HTTP_RETRY_DELAY=2), rasterio.open(CHM.format(k)) as r:
                    a = r.read(1, window=((ty * 4096, (ty + 1) * 4096), (0, 65536)))
                break
            except Exception:
                if attempt == 3: raise
                time.sleep(2 ** attempt)
        np.save(f + '.part.npy', np.floor((a >= TREE_M).reshape(256, 16, 4096, 16).mean((1, 3)) * 100 + 1e-6).astype(np.uint8))
        os.replace(f + '.part.npy', f)
    return job, np.load(f)

@njit(parallel=True, fastmath=True)
def runout(z, res, start, fx, fy, want, cap):
    """Largest up-angle (as a tangent) from each pixel to a start cell that faces it, without the
    slide having to climb more than 15 m on the way. Stops once it passes the top step.
    A simple 'alpha angle' screen, not a runout model."""
    H, Wd = z.shape; out = np.zeros((H, Wd), np.float32); D = 32; far = 2500.0
    for r in prange(256, H - 256):
        for c in range(256, Wd - 256):
            if not want[r >> 8, c >> 8]: continue
            best = 0.0; z0 = z[r, c]
            for k in range(D):
                if best >= cap: break
                a = 2 * math.pi * k / D; dx = math.cos(a); dy = math.sin(a); hi = z0; s = 1.0
                while best < cap:
                    d = s * res[r]
                    if d > far: break
                    rr = int(round(r + dy * s)); cc = int(round(c + dx * s))
                    if rr < 0 or cc < 0 or rr >= H or cc >= Wd: break
                    q = z[rr, cc]
                    if hi - q > 15: break
                    if q > hi: hi = q
                    # the start slope's downhill direction must point back within 45 degrees
                    if start[rr, cc] and -(fx[rr, cc] * dx + fy[rr, cc] * dy) > 0.707:
                        t = (q - z0) / d
                        if t > best: best = t
                    s += 1.0 if s < 40 else 2.0
            out[r, c] = best
    return out

def save(kind, x, y, idx, steps):
    im = Image.fromarray(idx.astype(np.uint8), 'P'); im.putpalette([v for s in steps for v in (s, s, s)])
    d = os.path.join(OUT, kind, str(x)); os.makedirs(d, exist_ok=True); f = os.path.join(d, f'{y}.png')
    im.save(f, optimize=True, bits=4 if len(steps) > 4 else 2); return os.path.getsize(f)

def main():
    os.makedirs(CACHE, exist_ok=True)
    tiles = zone_tiles(); blocks = sorted({(x >> 4, y >> 4) for x, y in tiles})
    print(len(tiles), 'tiles in', len(blocks), 'blocks', flush=True)
    rows = {(x >> 4, (y + d) >> 4, (y + d) & 15) for x, y in tiles for d in (-1, 0, 1)}
    rows = sorted(j for j in rows if j[:2] in set(blocks))
    ex = ThreadPoolExecutor(24); chm = ThreadPoolExecutor(4)
    size = {'trees': 0, 'below': 0}; t0 = time.time()
    tan = [math.tan(math.radians(a)) for a in BELOW]
    for n, (qx, qy) in enumerate(blocks):
        X, Y = qx * 16 - 1, qy * 16 - 1; N = 18 * 256   # one tile of padding for runout from next door
        z, trees = np.zeros((N, N), np.float32), np.zeros((N, N), np.uint8)
        for (x, y), a in ex.map(dem_tile, [(X + i, Y + j) for i in range(18) for j in range(18)]):
            z[(y - Y) * 256:(y - Y + 1) * 256, (x - X) * 256:(x - X + 1) * 256] = a
        # Padding outside every zone's own blocks counts as open ground, which can only add warnings.
        near = [j for j in rows if abs(j[0] - qx) <= 1 and Y <= j[1] * 16 + j[2] < Y + 18]
        for (a, b, ty), c in chm.map(canopy_row, near):
            r = (b * 16 + ty - Y) * 256; c0 = (a * 16 - X) * 256; lo, hi = max(0, c0), min(N, c0 + 4096)
            if hi > lo: trees[r:r + 256, lo:hi] = c[:, lo - c0:hi - c0]
        yy = (np.arange(N) + .5) / 256 + Y
        res = (40075016.686 / 2 ** Z / 256 / np.cosh(math.pi * (1 - 2 * yy / 2 ** Z))).astype(np.float32)
        gy, gx = np.gradient(z); gx /= res[:, None]; gy /= res[:, None]
        g = np.hypot(gx, gy); slope = np.degrees(np.arctan(g)); m = np.maximum(g, 1e-6)
        want = np.array([[(X + i, Y + j) in tiles for i in range(18)] for j in range(18)])
        up = runout(z, res, (slope >= 30) & (slope <= 60) & (trees < 70), (-gx / m).astype(np.float32), (-gy / m).astype(np.float32), want, tan[-1])
        for x, y in tiles:
            if (x >> 4, y >> 4) != (qx, qy): continue
            s = np.s_[(y - Y) * 256:(y - Y + 1) * 256, (x - X) * 256:(x - X + 1) * 256]
            size['trees'] += save('trees', x, y, np.digitize(trees[s], TREES) - 1, TREES)
            size['below'] += save('below', x, y, np.digitize(up[s], tan[1:]), BELOW)
        print(f'block {n + 1}/{len(blocks)}  {time.time() - t0:.0f}s  trees {size["trees"] / 1e6:.1f} MB  below {size["below"] / 1e6:.1f} MB', flush=True)
    index = {}
    for x, y in sorted(tiles):
        r = index.setdefault(x, [])
        if r and r[-1][1] == y - 1: r[-1][1] = y
        else: r.append([y, y])
    json.dump(index, open(os.path.join(OUT, 'index.json'), 'w'), separators=(',', ':'))
    print('done', size)

if __name__ == '__main__': main()
