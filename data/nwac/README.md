# NWAC avalanche data

Plain JSON files. A first version, built by hand from NWAC's published forecasts; expect the layout to change once refreshes are automated.

## Files
- `forecasts/<zone>.json`: latest forecast per zone (10 zones). Danger by elevation (1 Low .. 5 Extreme) for today and tomorrow, avalanche problems (likelihood, size, locations, aspects, elevations, summary; `locations` is the exact danger rose, like `"north upper"`), bottom line, hazard discussion (condensed).
- `zones.json`: outline and elevation band edges for each zone, from the feed. Refresh with `scripts/update_zones.py`.
- `history.jsonl`: one line per issued forecast: zone, date, danger, bottom line. Starts Dec 26, 2026.
- `observations.jsonl`: one line per observation: date, zone, location, observer, aspect, elevation_ft, avalanche_activity, snowpack, source.
- Lookups: `python3 scripts/query_nwac.py` from the repo root (see the main README).

## Where the data comes from
- Forecasts: avalanche.org public API, `https://api.avalanche.org/v2/public/product?type=forecast&center_id=NWAC&zone_id=<id>`
  and the list `https://api.avalanche.org/v2/public/products?avalanche_center_id=NWAC&date_start=..&date_end=..`.
  Zone ids: Olympics 3020, West Slopes North 3021, West Slopes Central 3022, West Slopes South 3023, Stevens Pass 3024,
  Snoqualmie Pass 3028, East Slopes North 3029, East Slopes Central 3030, East Slopes South 3031, Mt Hood 3032.
  Danger map for all zones: `https://api.avalanche.org/v2/public/products/map-layer/NWAC`.
- Observations: NWAC's raw observation feed needs authorization, so these are the observations NWAC cites in each
  forecast (hazard discussion and photo captions). That covers the key ones, not every public report.
- Text is condensed from the source, not verbatim. The forecast link in each file is the authority.

## Gaps and ideas
- Not every public observation; history only back to Dec 26, 2026.
- A scheduled GitHub Action could pull the forecast API each evening (NWAC publishes around 6 PM Pacific), overwrite `forecasts/`, and append to `history.jsonl`.
- The live page could show each spot's NWAC danger rating straight from the avalanche.org API.
