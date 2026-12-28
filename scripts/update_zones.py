"""Write data/nwac/zones.json: every NWAC forecast zone's outline and elevation bands, from the
avalanche.org feed. Re-run if NWAC redraws its zones, then re-run build_terrain.py.
  python3 scripts/update_zones.py
"""
import json, os, re, urllib.request
API = 'https://api.avalanche.org/v2/public/'
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'data', 'nwac', 'zones.json')

def get(p): return json.load(urllib.request.urlopen(API + p, timeout=40))

def bands(names):
    """'Middle Elevations <br>5500-4000ft' -> where middle and upper start, in feet."""
    lo = {b: min(map(int, re.search(r'(\d{4,5})\s*-\s*(\d{4,5})', names[b]).groups())) for b in ('lower', 'middle', 'upper')}
    assert lo['lower'] < lo['middle'] < lo['upper'], names
    return lo['middle'], lo['upper']

def main():
    center = {z['id']: z for z in get('avalanche-center/NWAC')['zones'] if z['status'] == 'active'}
    out = []
    for f in get('products/map-layer/NWAC')['features']:
        z, g = center[f['id']], f['geometry']
        assert g['type'] == 'Polygon' and len(g['coordinates']) == 1, z['name']
        mid, up = bands(z['config']['elevation_band_names'])
        out.append({'id': z['id'], 'name': z['name'], 'slug': z['url'].rstrip('/').split('/')[-1],
                    'middleFt': mid, 'upperFt': up, 'ring': [[round(a, 6), round(b, 6)] for a, b in g['coordinates'][0]]})
    out.sort(key=lambda z: z['name'])
    with open(OUT, 'w') as fh:
        fh.write('[\n' + ',\n'.join(json.dumps(z, separators=(',', ':')) for z in out) + '\n]\n')
    for z in out: print(z['id'], z['slug'], z['middleFt'], z['upperFt'], len(z['ring']))

if __name__ == '__main__': main()
