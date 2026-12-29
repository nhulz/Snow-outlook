# Tour library (Stevens Pass + Snoqualmie Pass), v2 — Dec 28, 2026

A starting list of known tours to filter against each day's NWAC forecast. It suggests
what to look at; it does not say any terrain is safe. Check every pick with the forecast,
recent observations, your own slope-angle map and what you see on the day.

## Files
- `tours.json` — 28 tours (18 Stevens, 10 Snoqualmie). Per tour: name, area, NWAC zone,
  access/approach, length, vertical, elevation (top/bottom), aspects, slope angle (avg/max),
  steeper terrain nearby, tree cover, treeline, overhead hazard, terrain traps, beginner note,
  `unconfirmed` (fields that still need checking) and `sources`.
- `sort_tours.py` — reads `../nwac/forecast_<zone>.json` and sorts the library the way Nathan
  reads terrain: first rule out the terrain with the most obvious risk today, then for each tour
  that's left list the **factors in play** and **ways to manage** them. There is always inherent
  risk, so it gives no safe/unsafe verdicts. Groups: Worth a look / Ruled out today / Needs data.
- `tours.geojson` — one point per tour for the map (see Locations below), joined by `id`.
- `sort_2026-12-28.md` / `sort_2026-12-28.json` — today's run, as text and as one record per
  tour (`id`, `zone`, `group`, `factors`, `manage`) for the map to join to `tours.geojson`.

Run it like this (wind = where the wind comes from, read from the NWAC text and NWS outlook):

    python3 sort_tours.py --wind stevens-pass=E,SW --wind snoqualmie-pass=S,SE,E \
                          --reactive stevens-pass=S,SE,SW --out sort_YYYY-MM-DD.md --json sort_YYYY-MM-DD.json

The script finds its data in either layout: this channel folder (`tours.json` beside it,
forecasts in `../nwac/forecast_<zone>.json`) or the repo (`data/tours/tours.json`,
`data/nwac/forecasts/<zone>.json`, script in `scripts/`).

## Locations (for the map)
Each tour has `location` = `anchor` (a named point near the tour), `trailhead`, `track` (empty
for now) and `accuracy` (what the point does and doesn't tell you). Anchors are USGS-named
summits, lakes or ski areas (via topozone.com / Wikipedia), each checked against USGS 3DEP
terrain tiles (all within ~70 ft). **They are not route lines.** 26 tours have an anchor;
Stormy's and Moonlight Bowl only have the Stevens Pass trailhead (the bowl is east of Heather
Ridge, north of US 2, but no coordinates were found). Yodelin uses the start of its
Alternate Approach. Real lines need GPX tracks (Backtrack's app, your own GPS, or guidebook maps);
drop them in and they can be added as `track`.

`scripts/import_gpx.py FOLDER --area NAME --zone SLUG --dry-run` measures GPX lines on the map's
terrain (length, elevations, ground steepness, aspects) and compares them with the library. This
repo is public: check a source's terms before committing its route lines (`data/tours/tracks/` is
ignored by git until then).

## On the map
`map.html` lists the zone's tours in their own panel (a second page of the sheet on phones), with
pins that open the same pages. The list is sorted in one of two ways:
1. From `sort_<date>.json`, if it was made for the forecast on screen (same `forecast_product`; the
   date is the Pacific day the forecast expires). It carries the winds, reactive aspects and notes
   someone read out of NWAC's text.
2. Otherwise by the same rules in `avy-core.js` (`classify`), applied to the live forecast. Nobody
   has read the wind, so every aspect counts as possibly loaded.

Within a group, the fewest concerns (`worry`) come first. An expired forecast is never sorted.
Change the rules in both places: a test fails if `classify` and `sort_tours.py` disagree.

## How the sort works (deliberately simple and visible)
Model entry (Stormy's, Dec 28):
- In play: possible storm slab on NE-E in the middle band; NE downwind of the SW wind; a 37 deg max pitch; tree cover unconfirmed.
- Ways to manage: stay in the trees; keep to lower-angle lines; check for drifts and cracking near the top; ski the steeper pitch one at a time; small test slopes and hand pits.

What counts toward "ruled out":
- Average angle 30°+ → ruled out. A 40°+ pitch counts against open terrain more than treed terrain.
- Each NWAC problem that matches the tour's aspects and elevation bands adds worry
  (more for "likely" than "possible"). Reaching a band rated Considerable adds worry.
- Aspects directly opposite today's wind are treated as lee (loaded). Open + mostly lee adds a lot.
- `--reactive` marks aspects NWAC calls out for a reactive weak layer.
- Trees lower the score a little; slide paths overhead raise it.

## Where the data came from
- Slope angles, aspects, lengths and vertical: Backtrack's public Stevens Pass and Snoqualmie
  Pass maps (backtrackmaps.com/explore), read Dec 28, 2026. Angles are along Backtrack's drawn
  line; "max" can be a short roll.
- Trailheads and some elevations: Mountaineers route pages (Skyline Lake/Tye Peak, Source Lake),
  Mountaineers blogs (Top 5 Beginner Ski Tours; Snoqualmie backcountry checklist),
  theoutbound.com (Kendall Knob), trip reports (sverdina.com Moonlight 2007, Turns All Year
  Moonlight Bowl Dec 2007), whereiskylemiller.com (Kendall Stumps mention).
- Most elevations are estimates (`confirmed: false`, basis given). NWAC band edges in `tours.json`: Snoqualmie lower 2,500–4,000, middle 4,000–5,500,
  upper 5,500–6,500 ft (from the avalanche.org feed). Stevens lower 3,000–5,000, middle 5,000–6,000, upper 6,000–7,000 ft (same feed).

## Gaps to fill (guidebooks are ideal for these)
- Absolute elevations for nearly every line, and Yodelin's trailhead elevation.
- Tree cover and overhead hazard for Stormy's, Moonlight Bowl, the Skyline and Lichtenberg lines.
- Slope angles/aspects for the Skyline Lake novice terrain, Kendall Stumps, Source Lake approach.
- Missing areas: Union Peak, Jove, Lanham, The Swath (Stevens); Hyak/Mt Catherine, Twin Lakes,
  Commonwealth Basin, Snow Lake (Snoqualmie).
- Moving to GitHub later: copy this folder to `data/tours/` and `scripts/` in nhulz/Snow-outlook
  (paths in sort_tours.py expect `../nwac/`).
