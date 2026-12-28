// Snow forecaster core: pure functions, no DOM, no network.
// Works in the browser (window.SF) and in Node (module.exports) for tests.
(function (root) {
  const TZ = 'America/Los_Angeles';
  const MM_PER_IN = 25.4, FT_PER_M = 3.28084;

  // Spots to track. elevFt is the height the models are scaled to.
  // base/top are approximate lift elevations, used to draw the snow line.
  const SPOTS = [
    { id: 'stevens', name: 'Stevens Pass', lat: 47.7448, lon: -121.089, elevFt: 4900, base: 4061, top: 5845, zone: 'Stevens Pass', nwac: 'stevens-pass' },
    { id: 'snoqualmie', name: 'Snoqualmie Pass', lat: 47.4235, lon: -121.4138, elevFt: 3100, base: 3000, top: 5420, zone: 'Snoqualmie Pass', nwac: 'snoqualmie-pass' },
    { id: 'crystal', name: 'Crystal Mountain', lat: 46.935, lon: -121.48, elevFt: 5200, base: 4400, top: 7012, zone: 'West Slopes South', nwac: 'west-slopes-south' },
    { id: 'baker', name: 'Mt Baker', lat: 48.857, lon: -121.667, elevFt: 4300, base: 3500, top: 5089, zone: 'West Slopes North', nwac: 'west-slopes-north' },
    { id: 'whitepass', name: 'White Pass', lat: 46.6375, lon: -121.3912, elevFt: 4600, base: 4500, top: 6500, zone: 'West Slopes South', nwac: 'west-slopes-south' },
    { id: 'mission', name: 'Mission Ridge', lat: 47.283, lon: -120.41, elevFt: 5700, base: 4570, top: 6820, zone: 'East Slopes Central', nwac: 'east-slopes-central' },
    { id: 'paradise', name: 'Paradise (Rainier)', lat: 46.786, lon: -121.736, elevFt: 5400, base: 5400, top: 5400, zone: 'West Slopes South', nwac: 'west-slopes-south' }
  ];

  // Open-Meteo model ids. HRRR only runs ~48 h, the others ~7 days.
  const MODELS = [
    { id: 'ecmwf_ifs025', label: 'ECMWF' },
    { id: 'gfs_seamless', label: 'GFS' },
    { id: 'gem_seamless', label: 'Canadian' },
    { id: 'icon_seamless', label: 'ICON' },
    { id: 'ncep_hrrr_conus', label: 'HRRR' }
  ];

  // ---------- time helpers ----------
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' });
  function pacificParts(ms) {
    const p = {};
    for (const x of fmt.formatToParts(new Date(ms))) p[x.type] = x.value;
    return { date: `${p.year}-${p.month}-${p.day}`, hour: +p.hour };
  }
  function addDays(dateStr, n) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const t = new Date(Date.UTC(y, m - 1, d + n));
    return t.toISOString().slice(0, 10);
  }
  // Day block = 6 AM to 6 PM Pacific, night block = 6 PM to 6 AM.
  function blockKey(ms) {
    const { date, hour } = pacificParts(ms);
    if (hour >= 6 && hour < 18) return date + 'D';
    return (hour >= 18 ? date : addDays(date, -1)) + 'N';
  }
  function blockList(nowMs, days) {
    const first = blockKey(nowMs), out = [first];
    let date = first.slice(0, 10), half = first.slice(10);
    while (out.length < days * 2) {
      if (half === 'D') half = 'N'; else { half = 'D'; date = addDays(date, 1); }
      out.push(date + half);
    }
    return out;
  }
  function blockLabel(key) {
    const [y, m, d] = key.slice(0, 10).split('-').map(Number);
    const wd = new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
    return key.endsWith('D') ? { top: wd, sub: `${m}/${d}` } : { top: wd, sub: 'night' };
  }

  // ISO 8601 duration like PT6H, P1D, P1DT12H -> hours
  function durationHours(s) {
    const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/.exec(s);
    if (!m) return 1;
    return (+(m[1] || 0)) * 24 + (+(m[2] || 0)) + (+(m[3] || 0)) / 60 || 1;
  }

  // NWS gridpoint series -> hourly map {ms: value}. Amounts are split evenly
  // across their hours; levels and temperatures are repeated.
  function nwsHourly(series, isAmount) {
    const out = new Map();
    if (!series || !Array.isArray(series.values)) return out;
    for (const v of series.values) {
      if (v.value == null) continue;
      const [startStr, durStr] = v.validTime.split('/');
      const start = Date.parse(startStr), hrs = Math.max(1, Math.round(durationHours(durStr)));
      for (let i = 0; i < hrs; i++) out.set(start + i * 3600e3, isAmount ? v.value / hrs : v.value);
    }
    return out;
  }

  // Turn NWS gridData properties into per-block summaries.
  function nwsBlocks(props, keys) {
    const snow = nwsHourly(props.snowfallAmount, true);      // mm
    const qpf = nwsHourly(props.quantitativePrecipitation, true); // mm
    const lvl = nwsHourly(props.snowLevel, false);           // m
    const out = {};
    for (const k of keys) out[k] = { snowIn: null, waterIn: null, lvlLoFt: null, lvlHiFt: null };
    const add = (map, fn) => { for (const [ms, v] of map) { const b = out[blockKey(ms)]; if (b) fn(b, v); } };
    add(snow, (b, v) => { b.snowIn = (b.snowIn || 0) + v / MM_PER_IN; });
    add(qpf, (b, v) => { b.waterIn = (b.waterIn || 0) + v / MM_PER_IN; });
    add(lvl, (b, v) => {
      const ft = v * FT_PER_M;
      b.lvlLoFt = b.lvlLoFt == null ? ft : Math.min(b.lvlLoFt, ft);
      b.lvlHiFt = b.lvlHiFt == null ? ft : Math.max(b.lvlHiFt, ft);
    });
    return out;
  }

  // Open-Meteo hourly for one location and one model -> per-block snow (in) and
  // mean freezing level (ft). Handles both suffixed (multi-model) and plain keys.
  function omBlocks(loc, modelId, keys) {
    const h = loc && loc.hourly;
    const out = {};
    for (const k of keys) out[k] = { snowIn: null, waterIn: null, frzFt: null };
    if (!h || !Array.isArray(h.time)) return out;
    const pick = name => h[`${name}_${modelId}`] || h[name] || [];
    const sn = pick('snowfall'), pr = pick('precipitation'), fz = pick('freezing_level_height');
    const offset = (loc.utc_offset_seconds || 0) * 1000; // app asks for GMT, so this is 0
    const fzSum = {}, fzN = {};
    h.time.forEach((t, i) => {
      // with timezone set, times are local wall clock without offset
      const ms = Date.parse(t + 'Z') - offset;
      const k = blockKey(ms), b = out[k];
      if (!b) return;
      if (sn[i] != null) b.snowIn = (b.snowIn || 0) + sn[i] / 2.54;   // cm -> in
      if (pr[i] != null) b.waterIn = (b.waterIn || 0) + pr[i] / MM_PER_IN;
      if (fz[i] != null) { fzSum[k] = (fzSum[k] || 0) + fz[i] * FT_PER_M; fzN[k] = (fzN[k] || 0) + 1; }
    });
    for (const k in fzSum) out[k].frzFt = fzSum[k] / fzN[k];
    return out;
  }

  function median(a) {
    const s = a.filter(x => x != null).sort((x, y) => x - y);
    if (!s.length) return null;
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  // Combine NWS and models for one spot and block.
  // Snow level falls back to model freezing level minus 1,000 ft.
  function combine(spot, nws, models) {
    const ms = models.map(m => m.snowIn).filter(x => x != null);
    const fz = models.map(m => m.frzFt).filter(x => x != null);
    const water = nws && nws.waterIn != null ? nws.waterIn : median(models.map(m => m.waterIn));
    const lvl = nws && nws.lvlHiFt != null ? nws.lvlHiFt : (fz.length ? median(fz) - 1000 : null);
    const main = nws && nws.snowIn != null ? nws.snowIn : median(ms);
    let kind = 'dry';
    if (water != null && water >= 0.04) {
      if (lvl != null && lvl > spot.elevFt + 500) kind = (main || 0) >= 0.5 ? 'mix' : 'rain';
      else if (lvl != null && lvl > spot.elevFt - 500) kind = 'mix';
      else kind = 'snow';
    } else if ((main || 0) >= 0.3) kind = 'snow';
    return {
      main, fromNws: !!(nws && nws.snowIn != null),
      lo: ms.length ? Math.min(...ms) : null, hi: ms.length ? Math.max(...ms) : null, nModels: ms.length,
      water, lvl, kind
    };
  }

  // Short readable inch values: <0.5 -> "T", else rounded.
  function inch(x) {
    if (x == null) return '';
    if (x < 0.5) return x < 0.05 ? '0' : 'T';
    if (x >= 10) return Math.round(x).toString();
    const h = Math.round(x * 2) / 2, w = Math.floor(h);
    return (w ? String(w) : '') + (h > w ? '½' : '');
  }

  // Find storms: runs of blocks where the biggest spot gets >= 3 in.
  function storms(keys, grid) {
    const out = [];
    let cur = null;
    keys.forEach(k => {
      let best = null;
      for (const id in grid) { const c = grid[id][k]; if (c && c.main != null && (!best || c.main > best.main)) best = { ...c, id }; }
      if (best && best.main >= 3) {
        if (!cur) cur = { from: k, to: k, peak: best };
        else { cur.to = k; if (best.main > cur.peak.main) cur.peak = best; }
      } else if (cur) { out.push(cur); cur = null; }
    });
    if (cur) out.push(cur);
    return out;
  }

  const api = { TZ, SPOTS, MODELS, pacificParts, blockKey, blockList, blockLabel, durationHours, nwsHourly, nwsBlocks, omBlocks, median, combine, inch, storms };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.SF = api;
})(typeof window !== 'undefined' ? window : globalThis);
