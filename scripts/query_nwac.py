"""Quick lookups in the NWAC store. Usage:
  python3 scripts/query_nwac.py <zone words>                 current forecast for a zone
  python3 scripts/query_nwac.py --obs <zone words> [--since YYYY-MM-DD]   observations
  python3 scripts/query_nwac.py --summary                    danger + top problem for every zone
"""
import json, glob, os, sys
D = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'data', 'nwac')
def forecasts():
    return [json.load(open(f)) for f in sorted(glob.glob(os.path.join(D, 'forecasts', '*.json')))]
def obs():
    return [json.loads(l) for l in open(os.path.join(D, 'observations.jsonl')) if l.strip()]
def match(z, words): return all(w in z.lower() for w in words)
NAMES = {1:'Low',2:'Moderate',3:'Considerable',4:'High',5:'Extreme'}
def fmt(d): return '/'.join(f"{k[0].upper()}:{NAMES[v]}" for k,v in d.items())
a = sys.argv[1:]
if not a or a[0] == '--summary':
    for f in forecasts():
        p = f['problems'][0]
        print(f"{f['zone']:20} {fmt(f['danger']['current']):40} {p['name']} ({p['likelihood']}, size {'-'.join(p['size'])})")
elif a[0] == '--obs':
    since = None
    if '--since' in a: i = a.index('--since'); since = a[i+1]; a = a[:i] + a[i+2:]
    words = [w.lower() for w in a[1:]]
    for o in sorted(obs(), key=lambda o: o['date'], reverse=True):
        if words and not match(o['zone'], words): continue
        if since and o['date'][:10] < since: continue
        print(json.dumps(o, indent=1))
else:
    words = [w.lower() for w in a]
    for f in forecasts():
        if match(f['zone'], words): print(json.dumps(f, indent=1))
