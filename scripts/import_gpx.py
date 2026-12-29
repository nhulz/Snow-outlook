"""Turn a folder of GPX files into measured route lines for the map.

  pip install numpy pillow
  python3 scripts/import_gpx.py FOLDER --area yodelin --zone stevens-pass [--source "where the GPX came from"]
      [--link "Descent 1=stevens-yodelin-descent-1"] [--dry-run]

Reads every .gpx track or route in FOLDER, samples the same terrain the map uses, and writes
data/tours/tracks/<area>.geojson. --link ties a line to a tour in tours.json by id. Names starting
with "Approach" or ending in "Approach" are up-tracks; everything else is a descent.

Measured per line: length, elevation range, vertical, the slope the LINE follows, and the steepness
and aspect of the GROUND it crosses (which is what matters for avalanches: a traverse can be a flat
line across a 35 degree slope). Drawn lines are only as good as their drawing.
"""
import argparse, collections, glob, io, json, math, os, urllib.request
import xml.etree.ElementTree as ET
import numpy as np
from PIL import Image

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']
Z, FT, STEP = 14, 3.28084, 10   # terrain zoom, feet per meter, meters between samples
_dem = {}

def xy(lon, lat):
    n = 2 ** Z * 256
    return (lon + 180) / 360 * n, (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n

def px(x, y):
    k = (x >> 8, y >> 8)
    if k not in _dem:
        u = f'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{Z}/{k[0]}/{k[1]}.png'
        a = np.asarray(Image.open(io.BytesIO(urllib.request.urlopen(u, timeout=40).read())).convert('RGB')).astype(float)
        _dem[k] = a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768
    return _dem[k][y & 255, x & 255]

def height(lon, lat):
    x, y = xy(lon, lat); x -= .5; y -= .5; i, j = int(x), int(y); a, b = x - i, y - j
    return (px(i, j) * (1 - a) + px(i + 1, j) * a) * (1 - b) + (px(i, j + 1) * (1 - a) + px(i + 1, j + 1) * a) * b

def ground(lon, lat):
    """Steepness (deg) and aspect index of the ground, over about 26 m."""
    d = 13 / 111320; e = d / math.cos(math.radians(lat))
    gx = (height(lon + e, lat) - height(lon - e, lat)) / 26; gy = (height(lon, lat + d) - height(lon, lat - d)) / 26
    return math.degrees(math.atan(math.hypot(gx, gy))), round(math.degrees(math.atan2(-gx, -gy)) % 360 / 45) % 8

def read(path):
    b = open(path, 'rb').read()
    if b'<!ENTITY' in b or b'<!DOCTYPE' in b: raise SystemExit(f'{path}: refusing GPX with a DOCTYPE')
    tag = lambda e: e.tag.split('}')[-1]
    for e in ET.fromstring(b):
        if tag(e) not in ('trk', 'rte'): continue
        name = next((c.text.strip() for c in e if tag(c) == 'name' and c.text), os.path.splitext(os.path.basename(path))[0])
        p = [(float(q.get('lon')), float(q.get('lat'))) for q in e.iter() if tag(q) in ('trkpt', 'rtept')]
        p = [a for i, a in enumerate(p) if i == 0 or a != p[i - 1]]
        assert all(-180 <= a <= 180 and -85 <= b <= 85 for a, b in p), path
        if len(p) > 1: yield name, p, 'recorded' if tag(e) == 'trk' and any(tag(q) == 'time' for q in e.iter()) else 'drawn'

def dist(a, b):
    k = math.cos(math.radians((a[1] + b[1]) / 2)); return math.hypot((a[0] - b[0]) * k, a[1] - b[1]) * 111320

def measure(p):
    s = [p[0]]
    for a, b in zip(p, p[1:]):
        n = max(1, round(dist(a, b) / STEP)); s += [(a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n) for i in range(1, n + 1)]
    h = [height(*q) for q in s]; g = [ground(*q) for q in s]; d = [dist(a, b) for a, b in zip(s, s[1:])]; L = sum(d)
    up = dn = 0; ref = h[0]                      # ignore wiggles under 3 m
    for v in h[1:]:
        if v - ref > 3: up += v - ref; ref = v
        elif ref - v > 3: dn += ref - v; ref = v
    steep = np.array([q[0] for q in g]); share = collections.Counter(COMPASS[q[1]] for q in g if q[0] >= 10); n = sum(share.values()) or 1
    return {'length_mi': round(L / 1609.34, 2), 'gain_ft': round(up * FT), 'loss_ft': round(dn * FT),
            'top_ft': round(max(h) * FT), 'bottom_ft': round(min(h) * FT), 'start_ft': round(h[0] * FT), 'end_ft': round(h[-1] * FT),
            'line_deg': round(math.degrees(math.atan(abs(h[-1] - h[0]) / L))),
            'ground_avg_deg': round(float(steep.mean())), 'ground_max_deg': round(float(steep.max())),
            'share_30_plus': round(float((steep >= 30).mean()), 2),
            'aspects': [a for a in COMPASS if share[a] / n >= .1]}

def main():
    ap = argparse.ArgumentParser(); ap.add_argument('folder'); ap.add_argument('--area', required=True); ap.add_argument('--zone', required=True)
    ap.add_argument('--source', default=''); ap.add_argument('--link', action='append', default=[]); ap.add_argument('--dry-run', action='store_true')
    a = ap.parse_args(); link = dict(l.split('=', 1) for l in a.link)
    lib = {t['id']: t for t in json.load(open(os.path.join(ROOT, 'data', 'tours', 'tours.json')))['tours']}; out = []
    for f in sorted(glob.glob(os.path.join(a.folder, '*.gpx'))):
        for name, p, how in read(f):
            low = name.lower(); kind = 'approach' if low.startswith('approach') or low.endswith('approach') else 'descent'
            m = measure(p); t = link.pop(name, None); assert t is None or t in lib, t
            if kind == 'descent' and m['start_ft'] < m['end_ft']: p = p[::-1]; m = measure(p)
            print(f'{name} ({kind}, {how}, {len(p)} points)', json.dumps(m))
            if t: q = lib[t]; print('   library:', q.get('length_mi'), 'mi', q.get('vert_ft'), 'ft', q['slope_deg'], q['aspects'], q['elevation_ft'].get('top'))
            out.append({'type': 'Feature', 'geometry': {'type': 'LineString', 'coordinates': [[round(x, 6), round(y, 6)] for x, y in p]},
                        'properties': {'name': name, 'kind': kind, 'zone': a.zone, 'area': a.area, 'tour': t, 'how': how, 'source': a.source, **m}})
    assert not link, f'no line named {list(link)}'
    if a.dry_run: return
    d = os.path.join(ROOT, 'data', 'tours', 'tracks'); os.makedirs(d, exist_ok=True)
    json.dump({'type': 'FeatureCollection', 'features': out}, open(os.path.join(d, a.area + '.geojson'), 'w'), indent=1)

if __name__ == '__main__': main()
