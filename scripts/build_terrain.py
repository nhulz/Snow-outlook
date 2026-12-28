"""Bake the tree cover + runout tiles used by map.html. Only needs re-running to add an area.

  pip install numpy numba rasterio pillow
  python3 scripts/build_terrain.py [cache_dir]

Writes data/terrain/snoqualmie/13/<x>/<y>.png, web-mercator tiles (about 13 m per pixel):
  red   = tree canopy cover, percent of ground under trees taller than 5 m
  green = steepest angle (degrees) looking up from this pixel to possible avalanche start
          terrain, 0 if none was found. Higher means closer under a steep slope.

Sources: AWS open terrain tiles (USGS 3DEP in this area); Meta / World Resources Institute
1 m global canopy height map (CC BY 4.0).
"""
import io, math, os, sys, urllib.request
from concurrent.futures import ThreadPoolExecutor
import numpy as np, rasterio
from numba import njit, prange
from PIL import Image

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
OUT = os.path.join(ROOT, 'data', 'terrain', 'snoqualmie')
CACHE = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, '.cache')
W, S, E, N = -121.716, 47.190, -121.201, 47.549   # NWAC Snoqualmie Pass zone
Z, PAD = 13, 1                                     # PAD tiles so slopes just outside still count
TREE_M = 5
DEM = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{}/{}/{}.png'
CHM = '/vsicurl/https://dataforgood-fb-data.s3.amazonaws.com/forests/v1/alsgedi_global_v6_float/chm/{}.tif'

def tile(lat, lon, z):
    n = 2 ** z
    return int((lon + 180) / 360 * n), int((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n)

x0, y0 = tile(N, W, Z); x1, y1 = tile(S, E, Z)
px0, py0, px1, py1 = x0 - PAD, y0 - PAD, x1 + PAD, y1 + PAD
nx, ny = px1 - px0 + 1, py1 - py0 + 1

def dem_tile(xy):
    x, y = xy; f = os.path.join(CACHE, f'dem_{Z}_{x}_{y}.png')
    if not os.path.exists(f):
        b = urllib.request.urlopen(DEM.format(Z, x, y), timeout=60).read()
        open(f, 'wb').write(b)
    a = np.asarray(Image.open(f).convert('RGB')).astype(np.float32)
    return xy, a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768

def load_dem():
    out = np.zeros((ny * 256, nx * 256), np.float32)
    with ThreadPoolExecutor(12) as ex:
        for (x, y), a in ex.map(dem_tile, [(x, y) for x in range(px0, px1 + 1) for y in range(py0, py1 + 1)]):
            r, c = (y - py0) * 256, (x - px0) * 256
            out[r:r + 256, c:c + 256] = a
    return out

def canopy_part(job):
    """Percent canopy for one row of z13 tiles inside one z9 source file."""
    qx, qy, ty, c0, c1 = job
    k = ''.join(str(((qx >> i) & 1) + 2 * ((qy >> i) & 1)) for i in range(8, -1, -1))
    f = os.path.join(CACHE, f'chm_{k}_{ty}_{c0}_{c1}.npy')
    if not os.path.exists(f):
        with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN='EMPTY_DIR'), rasterio.open(CHM.format(k)) as r:
            a = r.read(1, window=((ty * 4096, (ty + 1) * 4096), (c0 * 4096, (c1 + 1) * 4096)))
        h, w = a.shape
        np.save(f, ((a >= TREE_M).reshape(h // 16, 16, w // 16, 16).mean((1, 3)) * 100).astype(np.float32))
    return job, np.load(f)

def load_canopy():
    out = np.zeros((ny * 256, nx * 256), np.float32)
    jobs = []
    for qx in range(px0 >> 4, (px1 >> 4) + 1):
        for qy in range(py0 >> 4, (py1 >> 4) + 1):
            c0, c1 = max(px0, qx * 16) - qx * 16, min(px1, qx * 16 + 15) - qx * 16
            for y in range(max(py0, qy * 16), min(py1, qy * 16 + 15) + 1):
                jobs.append((qx, qy, y - qy * 16, c0, c1))
    with ThreadPoolExecutor(6) as ex:
        for (qx, qy, ty, c0, c1), a in ex.map(canopy_part, jobs):
            r, c = (qy * 16 + ty - py0) * 256, (qx * 16 + c0 - px0) * 256
            out[r:r + a.shape[0], c:c + a.shape[1]] = a
    return out

@njit(parallel=True, fastmath=True)
def runout(z, res, start, fx, fy):
    """Largest up-angle from each pixel to a start cell that faces it, without the slide having to
    climb more than 15 m on the way. A simple 'alpha angle' screen, not a runout model."""
    H, Wd = z.shape; out = np.zeros((H, Wd), np.float32); D = 32; far = 2500.0
    for r in prange(H):
        for c in range(Wd):
            best = 0.0; z0 = z[r, c]
            for k in range(D):
                a = 2 * math.pi * k / D; dx = math.cos(a); dy = math.sin(a)
                hi = z0; s = 1.0
                while True:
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
            out[r, c] = math.degrees(math.atan(best))
    return out

def main():
    os.makedirs(CACHE, exist_ok=True)
    z, trees = load_dem(), load_canopy()
    rows = (np.arange(z.shape[0]) + .5) / 256 + py0
    res = (40075016.686 / 2 ** Z / 256 * np.cos(np.arctan(np.sinh(math.pi * (1 - 2 * rows / 2 ** Z))))).astype(np.float32)
    gy, gx = np.gradient(z); gx /= res[:, None]; gy /= res[:, None]
    g = np.hypot(gx, gy); slope = np.degrees(np.arctan(g))
    start = (slope >= 30) & (slope <= 60) & (trees < 70)
    m = np.maximum(g, 1e-6)
    ang = runout(z, res, start, (-gx / m).astype(np.float32), (-gy / m).astype(np.float32))
    print(f'canopy mean {trees.mean():.0f}%  start terrain {start.mean():.0%}')
    flat = slope < 25
    for t in (20, 23, 25, 28, 30): print(f'  under-25-degree ground with up-angle >= {t}: {(ang[flat] >= t).mean():.0%}')
    total = 0
    for x in range(x0, x1 + 1):
        os.makedirs(os.path.join(OUT, str(Z), str(x)), exist_ok=True)
        for y in range(y0, y1 + 1):
            r, c = (y - py0) * 256, (x - px0) * 256
            t = trees[r:r + 256, c:c + 256]; a = ang[r:r + 256, c:c + 256]
            rgb = np.zeros((256, 256, 3), np.uint8)
            rgb[..., 0] = np.round(t / 5) * 5
            rgb[..., 1] = np.where(a < 15, 0, np.round(a))
            f = os.path.join(OUT, str(Z), str(x), f'{y}.png')
            Image.fromarray(rgb).save(f, optimize=True); total += os.path.getsize(f)
    print(f'z{Z} x {x0}-{x1}, y {y0}-{y1}: {(x1 - x0 + 1) * (y1 - y0 + 1)} tiles, {total / 1e6:.1f} MB')

if __name__ == '__main__': main()
