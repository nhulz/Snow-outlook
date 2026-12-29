"""Sort the tour library against the current NWAC forecasts.

Usage:
  python3 sort_tours.py [--wind ZONE=DIR,DIR] [--reactive ZONE=ASPECT,ASPECT] [--out FILE.md] [--json FILE.json]

  --json writes one record per tour (id, zone, group, factors, manage) that the map can join to
  tours.geojson by id.

  --wind      wind directions blowing today (where the wind comes FROM), read from the NWAC text
              and NWS outlook, e.g. --wind stevens-pass=E,SW --wind snoqualmie-pass=S,SE,E
              List all eight when NWAC says slabs could be on any aspect.
  --reactive  aspects NWAC says are extra reactive right now, e.g. --reactive stevens-pass=S,SE,SW

  --note      something NWAC reported that you should see above the list,
              e.g. --note "stevens-pass=Dec 28: large natural avalanche on Lichtenberg Mtn"

First pass rules out the terrain with the most obvious risk today. For everything else it lists
the factors in play and ways to manage them, not a safe/unsafe verdict: there is always risk.
Every pick needs checking against the forecast, recent observations and your own map and eyes.
"""
import json, os, sys, glob
HERE = os.path.dirname(os.path.abspath(__file__))

def find_tours():
    for p in (os.path.join(HERE, 'tours.json'), os.path.join(HERE, '..', 'data', 'tours', 'tours.json')):
        if os.path.exists(p): return p
    sys.exit('tours.json not found')

def load_forecasts():
    """Works in the channel folder (../nwac/forecast_<zone>.json) and in the repo (data/nwac/forecasts/<zone>.json)."""
    out = {}
    for f in glob.glob(os.path.join(HERE, '..', 'nwac', 'forecast_*.json')):
        out[os.path.basename(f)[9:-5]] = json.load(open(f))
    for f in glob.glob(os.path.join(HERE, '..', 'data', 'nwac', 'forecasts', '*.json')):
        out.setdefault(os.path.basename(f)[:-5], json.load(open(f)))
    return out
COMPASS = ['N','NE','E','SE','S','SW','W','NW']
DANGER = {1:'Low',2:'Moderate',3:'Considerable',4:'High',5:'Extreme'}

def opp(d): return COMPASS[(COMPASS.index(d)+4) % 8]
def nbrs(d): i = COMPASS.index(d); return {COMPASS[(i-1)%8], d, COMPASS[(i+1)%8]}
def parse_kv(args, flag):
    out = {}
    for i, a in enumerate(args):
        if a == flag:
            z, v = args[i+1].split('='); out[z] = [x.strip().upper() for x in v.split(',') if x.strip()]
    return out
def bands_for(t, cfg):
    e = t.get('elevation_ft') or {}
    top, bot = e.get('top'), e.get('bottom')
    if top is None and bot is None: return None
    top = top if top is not None else bot; bot = bot if bot is not None else top
    lo, hi = cfg['lower_below'], cfg['upper_above']
    b = []
    if top > hi: b.append('upper')
    if top > lo and bot < hi: b.append('middle')
    if bot < lo: b.append('lower')
    return b
def treed(t):
    tc = (t.get('tree_cover') or '').lower()
    if tc.startswith('unconfirmed') or 'open bowl' in tc: return False
    return any(w in tc for w in ('treed','trees','glade','forest','old-growth'))

def is_known(v): return v and not str(v).lower().startswith('unconfirmed')

def classify(t, fc, cfg, wind, reactive):
    """Returns (group, factors, manage, worry). Keep in step with classify() in avy-core.js. group: 'ruled out', 'worth a look' or 'needs data'."""
    factors, manage, worry = [], [], 0
    sd = t.get('slope_deg') or {}; avg, mx = sd.get('avg'), sd.get('max')
    asp = set(t.get('aspects') or [])
    if avg is None or not asp:
        return 'needs data', ['no slope angle or aspect data yet'], ['fill from a guidebook or your slope-angle map'], None
    bands = bands_for(t, cfg); danger = fc['danger']['current']
    is_treed = treed(t)
    # problems vs aspect/elevation
    for p in fc['problems']:
        p_asp = set(COMPASS) if 'all' in p['aspects'] else set(a.strip().upper() for a in p['aspects'].split(','))
        hit_b = [b for b in (bands or []) if b in p['elevations']] if bands else p['elevations']
        if asp & p_asp and hit_b:
            worry += 1 if p['likelihood'] in ('possible','unlikely') else 2
            factors.append(f"{p['name'].lower()} {p['likelihood']} (size {'-'.join(p['size'])}) on {'-'.join(t['aspects'])} in the {'/'.join(hit_b)} band")
    hi = [b for b in (bands or ['upper']) if danger.get(b, 0) >= 3]
    if hi:
        worry += 1
        factors.append(f"reaches the {hi[0]} band, rated {DANGER[danger[hi[0]]]}" if bands else f"elevation unknown; {DANGER[danger['upper']]} up high")
        manage.append(f"keep below the {hi[0]} band or turn around before it" if bands else "confirm the elevation against NWAC's bands")
    # wind
    lee = {}
    for d in wind.get(t['zone'], []): lee[opp(d)] = d
    lee_hit = [a for a in t['aspects'] if a in lee]
    if lee_hit:
        frac = len(lee_hit) / len(asp)
        worry += (2 if not is_treed else 1) if frac >= 0.5 else 0
        factors.append("shifting winds have loaded slopes on any aspect (possible wind slab near the top)" if len(lee) == 8 else '; '.join(f"{a} is downwind of the {lee[a]} wind" for a in lee_hit) + " (possible wind slab near the top)")
        manage.append("check for drifts, stiff wind-packed snow and shooting cracks near the top and on rolls")
    re = sorted(asp & set(reactive.get(t['zone'], [])), key=COMPASS.index)
    if re and len(re) / len(asp) >= 0.5:
        worry += 2
        factors.append(f"faces {'-'.join(re)}, where NWAC says the buried weak layer is most reactive")
        manage.append("hand pits or a small test slope on that aspect before committing")
    # angle
    if avg >= 30:
        worry += 3; factors.append(f"averages {avg} deg (max {mx}): avalanche terrain on its own")
    elif mx is not None and mx >= 35:
        worry += (2 if mx >= 40 and not is_treed else 1)
        factors.append(f"a {mx} deg max pitch (averages {avg})")
        manage.append(f"find the {mx} deg pitch on your map; go around it or ski it one at a time")
        manage.append("keep to the lower-angle lines")
    else:
        manage.append("keep it low-angle: stay off steeper side slopes")
    # cover
    if is_treed:
        worry -= 1; manage.insert(0, "stay in the trees")
    elif is_known(t.get('tree_cover')):
        factors.append(f"open slopes ({t['tree_cover']})")
    else:
        factors.append("tree cover unconfirmed (may have open patches)")
        manage.insert(0, "check on your map whether you can stay in the trees")
    oh = (t.get('overhead_hazard') or ''); ohl = oh.lower()
    if 'avalanche path' in ohl or 'slide path' in ohl:
        worry += 2; factors.append("under slide paths: " + oh)
        manage.append("cross runouts one at a time and quickly; don't stop or regroup under them")
    elif is_known(oh):
        factors.append("overhead: " + oh)
    tt = t.get('terrain_traps') or ''
    if is_known(tt):
        factors.append("terrain traps: " + tt)
        manage.append("don't linger in gullies, creeks or runouts")
    if not (t.get('elevation_ft') or {}).get('confirmed'):
        factors.append("elevation is an estimate")
    manage.append("use small test slopes and hand pits") if any(p['name'].lower().startswith(('storm','wind')) for p in fc['problems']) else None
    group = 'ruled out' if (avg >= 30 or worry >= 5) else 'worth a look'
    # de-duplicate, keep order
    seen=set(); manage=[m for m in manage if not (m in seen or seen.add(m))]
    return group, factors, manage, worry

def main(a):
    lib = json.load(open(find_tours()))
    fcs = load_forecasts()
    results = []
    wind, reactive = parse_kv(a, '--wind'), parse_kv(a, '--reactive')
    notes = {}
    for i, x in enumerate(a):
        if x == '--note': z, v = a[i+1].split('=', 1); notes.setdefault(z, []).append(v)
    out = []
    zones = sorted({t['zone'] for t in lib['tours']})
    for z in zones:
        fc = fcs.get(z)
        if not fc: out.append(f"## {z}: no forecast file"); continue
        dn = fc['danger']['current']
        out.append(f"## {fc['zone']}: forecast valid until {fc['expires']}")
        out.append(f"Danger: upper {DANGER[dn['upper']]}, middle {DANGER[dn['middle']]}, lower {DANGER[dn['lower']]}. "
                   f"Problem: " + '; '.join(f"{p['name']} ({p['likelihood']}, size {'-'.join(p['size'])})" for p in fc['problems']))
        if z in wind: out.append(f"Winds used: from {','.join(wind[z])}.")
        if z in reactive: out.append(f"Extra-reactive aspects used: {','.join(reactive[z])}.")
        for n in notes.get(z, []): out.append(f"NWAC reported: {n}")
        res = {'worth a look':[], 'ruled out':[], 'needs data':[]}
        cfg = lib['nwac_bands_ft'].get(z, lib['nwac_bands_ft']['default'])
        for t in lib['tours']:
            if t['zone'] != z: continue
            g, f, m, w = classify(t, fc, cfg, wind, reactive)
            res[g].append((t, f, m))
            results.append({"id": t['id'], "zone": z, "group": g, "factors": f, "manage": m, "worry": w,
                            "forecast_product": fc.get('product_id'), "forecast_expires": fc.get('expires')})
        out.append(f"\n### Worth a look (still has risk: these are the factors to weigh)")
        for t, f, m in res['worth a look']:
            sd = t['slope_deg']
            out.append(f"\n**{t['name']}** ({'-'.join(t['aspects'])}, avg {sd['avg']} / max {sd['max']} deg)")
            out.append("- In play: " + '; '.join(f))
            out.append("- Ways to manage: " + '; '.join(m))
        out.append(f"\n### Ruled out today (most obvious risk)")
        for t, f, m in res['ruled out']:
            out.append(f"- **{t['name']}** ({'-'.join(t['aspects'])}): " + '; '.join(f))
        if res['needs data']:
            out.append(f"\n### Needs data")
            for t, f, m in res['needs data']:
                out.append(f"- **{t['name']}**: {f[0]}; {m[0]}")
        out.append('')
    txt = '\n'.join(out)
    if '--out' in a: open(a[a.index('--out')+1], 'w').write(txt)
    if '--json' in a:
        json.dump({"winds": wind, "reactive": reactive, "notes": notes, "results": results}, open(a[a.index('--json')+1], 'w'), indent=1)
    print(txt)
if __name__ == '__main__': main(sys.argv[1:])
