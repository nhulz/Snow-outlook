# Snow-outlook
Tracking snowfall and backcountry conditions in the PNW

## Live outlook page
`index.html` (with `core.js` and `app.js`) pulls fresh forecasts in your browser each time you open it or press Refresh. It's served by GitHub Pages from the root of `main`.

- **NWS forecast grids** for each spot (snowfall, precipitation, snow level), plus the text forecast for the spot you pick.
- **Five weather models** through Open-Meteo: ECMWF, GFS, Canadian GEM, ICON and HRRR (HRRR only covers about two days).
- Both are free and need no key. The last pull is saved in the browser, so it still shows if a feed is down.

How to read it:
- Rows are spots, columns are 12-hour blocks (day 6 AM to 6 PM, night 6 PM to 6 AM), Pacific time, for 7 days.
- The big number is the NWS forecast. Italic means NWS had nothing there and the number is the middle of the models.
- The small range is the spread across models. A wide range means low confidence.
- "rain" means the snow level is above that spot's elevation.
- Tap a spot name for its block-by-block table and the NWS text forecast.

To change spots, edit `SPOTS` at the top of `core.js` (name, latitude, longitude, and the elevation in feet to forecast for). To run it locally, open `index.html` in a browser.

## Avalanche terrain map
`map.html` (with `avy-core.js`, `map.js` and `avy-worker.js`) shades any of the ten NWAC forecast zones by combining the live NWAC forecast with slope angle, aspect, elevation and tree cover. Tap a point to see why it got its color. Other views show overhead hazard, slope angle, aspect or tree cover alone.

- Pick a zone at the top of the panel, or link straight to one with `map.html?zone=stevens-pass`. Each zone uses its own forecast, danger rose and elevation bands. Zoomed out, zones show their highest danger rating; tap one to open it.
- The map fills the screen with the details floating over it. On a phone, drag the details sheet (or tap its handle) to make it small, medium with a square of map above, or tall. On a computer, use Hide / Show.
- **It's a planning aid, not a safety rating.** Green means gentler ground, not safe ground.
- **Slide paths** are traced downhill in the browser from slopes over 30° that match the day's problems. They run farther when NWAC lists bigger avalanches or danger is High, and fade with distance. Less likely problems are drawn a grade fainter. If `data/tours/sort_<date>.json` was made for the same forecast, its winds mark which wind slab slopes are most loaded. It's a screening estimate: real slides can run farther. Tune it with `RULES.reach`.
- **Tours** (Stevens and Snoqualmie) have their own panel, sorted for the day's forecast: on the right on a computer, a swipe away on a phone. See `data/tours/README.md`.
- The rules (slope cutoffs, how much trees count, how far slides might run) are in `RULES` and `score()` in `avy-core.js`.
- The forecast comes from the avalanche.org API each time the page opens. If that fails it shows the copy in `data/nwac/forecasts/`, marked as saved.
- Elevation loads live from the AWS open terrain tiles. Tree cover and a general "below any steep slope" check are baked into `data/terrain/` by `scripts/build_terrain.py`, stored in steps to keep the files small.
- Zone outlines and bands are in `data/nwac/zones.json` (`scripts/update_zones.py`). The page also checks the live feed for changed bands.
- MapLibre GL JS 6.23.1 is in `vendor/maplibre/`. No key or build step.
- It needs a web server: `python3 -m http.server`, then open `http://localhost:8000/map.html`.
- Tests: `node --test tests/*.test.js`

Sources: USGS The National Map; AWS Terrain Tiles (USGS 3DEP); canopy height by Meta and World Resources Institute (CC BY 4.0); forecast by NWAC.

## NWAC avalanche data
`data/nwac/` holds a snapshot of Northwest Avalanche Center forecasts and the observations they cite. See `data/nwac/README.md`.

Quick lookups:
```
python3 scripts/query_nwac.py --summary
python3 scripts/query_nwac.py snoqualmie
python3 scripts/query_nwac.py --obs stevens pass --since 2026-12-24
```

## Tour library
`data/tours/` holds 28 Stevens Pass and Snoqualmie Pass tours (slope angles, aspects, elevations,
tree cover, hazards, sources) and `tours.geojson` with one point per tour. `scripts/sort_tours.py`
sorts them against the saved NWAC forecasts: it first rules out the terrain with the most obvious
risk, then lists the factors in play and ways to manage them for the rest. See
`data/tours/README.md`.
```
python3 scripts/sort_tours.py --wind stevens-pass=E,SW --wind snoqualmie-pass=S,SE,E \
  --reactive stevens-pass=S,SE,SW --json data/tours/sort_YYYY-MM-DD.json
```
