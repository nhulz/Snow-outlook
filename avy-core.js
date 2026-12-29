// Avalanche map core: pure functions, no DOM, no network. Browser (window.AVY) and Node.
//
// The combined view asks, for each point: does a forecast problem apply on this aspect and
// elevation, how steep is it, is it in dense trees, and is it below steep slopes? These are
// planning rules of thumb, not a stability model. Change the numbers in RULES to tune it.
(function (root) {
  const ASPECTS = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];
  const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const BANDS = ['lower', 'middle', 'upper'];
  const DANGER = ['No rating', 'Low', 'Moderate', 'Considerable', 'High', 'Extreme'];

  const RULES = {
    gentle: 25,       // under this, a slope is unlikely to slide itself
    steep: 30, prime: 35,
    treesWind: 50,    // (tree cover is baked in steps of 0/10/25/50/70/90) % canopy that lowers concern one step for wind slabs
    treesOther: 70,   // ... and for every other problem
    farBelow: 25,     // baked up-angle that marks ground as below steep slopes of any kind
    farBelowBig: 20,  // same, on High+ days or when size 3+ is possible (baked in steps of 0/20/25)
    minPatch: 6,      // start zones smaller than this many 13 m cells (about 1/4 acre) are ignored
    // How far slides are drawn, by the largest avalanche size NWAC lists. Three grades each:
    // [foot of the path, within reach, outer edge]. High+ danger moves down one row.
    //   angles: friction, as the angle at which a slide stops gaining ground. Smaller = longer.
    //   head: speed limit, as meters of fall a slide can "store". Small slides never build much
    //         speed however tall the slope, so they stop near its foot. On flat ground the
    //         run past the foot is about head / tan(angle): 120 m at most for size 2, 400 m for 3.
    // The same two limits Flow-Py uses. The numbers are estimates to tune against real terrain.
    reach: [
      { size: 1.5, angles: [36, 32, 29], head: [5, 15, 30] },
      { size: 2, angles: [33, 29, 26], head: [15, 30, 60] },
      { size: 3, angles: [29, 25, 22], head: [50, 100, 160] },
      { size: 9, angles: [26, 22, 19], head: [120, 200, 270] }
    ]
  };

  const LEVELS = [
    { name: 'Gentler ground', hint: 'Under 25°, not below steep slopes', color: [111, 178, 92] },
    { name: 'Some concern', hint: '25–30° where a problem applies, or steep where none is listed', color: [240, 216, 78] },
    { name: 'More concern', hint: 'Steep with a listed problem. Dense trees lower a slope one step', color: [242, 145, 44] },
    { name: 'High concern', hint: 'Steeper, or a higher danger rating', color: [212, 58, 47] },
    { name: 'Highest concern', hint: '35°+ with a listed problem and Considerable or higher danger', color: [106, 32, 122] }
  ];
  // Gentle ground under slopes that match today's problem, by how far out it is.
  const OVER = [null,
    { name: 'Gentle, outer edge of a slide path', hint: 'Only the longest slides expected today', color: [214, 150, 50], width: 2 },
    { name: 'Gentle, within reach from above', hint: 'Slides from matching slopes could run this far', color: [214, 110, 40], width: 3 },
    { name: 'Gentle, at the foot of a slide path', hint: 'Most exposed: close below matching slopes', color: [196, 60, 40], width: 5 }
  ];
  const FAR = { name: 'Gentle, below other steep slopes', hint: 'Past today’s expected reach, or under slopes with no listed problem', color: [172, 196, 122] };

  const SLOPES = [
    { min: 0, label: 'Under 25°', color: [150, 200, 110] }, { min: 25, label: '25–30°', color: [240, 216, 78] },
    { min: 30, label: '30–35°', color: [242, 145, 44] }, { min: 35, label: '35–40°', color: [212, 58, 47] },
    { min: 40, label: '40–45°', color: [142, 48, 140] }, { min: 45, label: 'Over 45°', color: [62, 62, 150] }
  ];
  const ASPECT_COLORS = [[88, 110, 200], [96, 170, 214], [90, 190, 160], [150, 200, 90], [236, 214, 84], [240, 160, 70], [214, 100, 90], [150, 100, 180]];

  // Each NWAC zone has its own band edges. Ground below the lower band counts as lower, above the upper as upper.
  const bandOf = (ft, zone) => ft >= zone.upperFt ? 2 : ft >= zone.middleFt ? 1 : 0;
  // "Middle Elevations <br>5500-4000ft" -> 4000. Null if NWAC changes the wording.
  function bandEdges(names) {
    const lo = b => { const m = /(\d{4,5})\s*-\s*(\d{4,5})/.exec((names && names[b]) || ''); return m ? Math.min(+m[1], +m[2]) : NaN; };
    const e = { middleFt: lo('middle'), upperFt: lo('upper') };
    return lo('lower') < e.middleFt && e.middleFt < e.upperFt ? e : null;
  }
  const aspectOf = deg => Math.round((((deg % 360) + 360) % 360) / 45) % 8;

  // avalanche.org product or our saved snapshot -> one shape
  function normalize(raw) {
    if (!raw) return null;
    const live = Array.isArray(raw.danger);
    const day = d => { const x = live ? raw.danger.find(r => r.valid_day === d) : raw.danger && raw.danger[d]; return x ? BANDS.map(b => +x[b] > 0 ? +x[b] : 0) : [0, 0, 0]; };
    const list = (live ? raw.forecast_avalanche_problems : raw.problems) || [];
    return {
      published: raw.published_time || raw.published || null, expires: raw.expires_time || raw.expires || null,
      id: raw.id || raw.product_id || null, author: raw.author || '', bottomLine: raw.bottom_line || '',
      today: day('current'), tomorrow: day('tomorrow'),
      problems: list.slice().sort((a, b) => a.rank - b.rank).map(p => ({
        name: p.name, likelihood: p.likelihood || '', size: p.size || [], text: p.discussion || p.summary || '',
        where: whereMask(p.location || p.locations || [])
      }))
    };
  }
  // ["north upper", ...] -> 24 flags, index band * 8 + aspect
  function whereMask(locs) {
    const m = new Array(24).fill(false);
    for (const l of locs) {
      const [a, b] = String(l).toLowerCase().trim().split(/\s+/), i = ASPECTS.indexOf(a), j = BANDS.indexOf(b);
      if (i >= 0 && j >= 0) m[j * 8 + i] = true;
    }
    return m;
  }

  const isWind = p => /wind slab/i.test(p.name);
  // Precompute everything that doesn't change from pixel to pixel. pick = problem index or null for all.
  // winds = compass points the wind blows FROM (['S','SE']), or null when nobody has read them for this forecast.
  function context(fc, pick, winds) {
    const ps = fc.problems.filter((_, i) => pick == null || i === pick);
    const treeAt = new Array(24).fill(-1);   // canopy % that helps here; -1 = no problem listed
    ps.forEach(p => { const t = isWind(p) ? RULES.treesWind : RULES.treesOther;
      p.where.forEach((on, i) => { if (on) treeAt[i] = Math.max(treeAt[i], t); }); });
    const high = Math.max(...fc.today) >= 4, sizeOf = p => Math.max(1, ...p.size.map(parseFloat).filter(isFinite));
    const lee = winds && winds.length ? winds.map(w => (COMPASS.indexOf(w) + 4) % 8) : null;
    // One entry per problem: how far its slides are drawn, and which grade each start zone tops out at.
    const paths = ps.map(p => {
      const row = RULES.reach.findIndex(r => sizeOf(p) <= r.size), { angles, head } = RULES.reach[Math.min(RULES.reach.length - 1, row + (high ? 1 : 0))];
      const less = /possible|unlikely/i.test(p.likelihood) ? 1 : 0;
      return { angles, head, seed: p.where.map((on, i) => !on ? 9 : Math.min(2, less + (lee && isWind(p) && !lee.includes(i & 7) ? 1 : 0))) };
    });
    const big = high || fc.problems.some(p => sizeOf(p) >= 3);
    return { treeAt, danger: fc.today, paths, lee, far: big ? RULES.farBelowBig : RULES.farBelow };
  }

  // Concern for the slope itself, 0..4
  function score(slope, asp, band, canopy, ctx) {
    if (slope < RULES.gentle) return 0;
    const need = ctx.treeAt[band * 8 + asp], d = ctx.danger[band];
    if (need < 0) return slope < RULES.steep ? 0 : slope >= RULES.prime && d >= 3 ? 2 : 1;
    let v = slope < RULES.steep ? 1 : slope < RULES.prime ? 2 : 3;
    v += d >= 4 ? 2 : d === 3 ? 1 : d === 1 ? -1 : 0;
    if (canopy >= need) v -= 1;
    return Math.max(1, Math.min(4, v));
  }

  // Traces slides down from every start zone that matches today's problems.
  //   e, trees: N x N elevation (m) and canopy (%); res: meters per cell; crop: edge cells to drop
  // Returns one byte per kept cell: grade (0 none, 1 faint .. 3 strongest) << 5 | start class (band * 8 + aspect).
  // Method: energy line. A slide leaving height z loses tan(angle) meters of energy per meter
  // travelled, can only build up so much speed for its size, and stops when none is left. On slopes it follows the fall line and spreads a bit;
  // on flats and lakes it fans out. A screening tool, not a runout model.
  function overhead(e, trees, N, res, crop, zone, paths) {
    const n = N * N, cls = new Uint8Array(n).fill(255), best = new Float32Array(n);
    const off = [-N - 1, -N, -N + 1, -1, 1, N - 1, N, N + 1], len = [Math.SQRT2, 1, Math.SQRT2, 1, 1, Math.SQRT2, 1, Math.SQRT2].map(d => d * res);
    let lo = Infinity, hi = -Infinity; // elevation range
    for (let i = 0; i < n; i++) { if (e[i] < lo) lo = e[i]; if (e[i] > hi) hi = e[i]; }
    for (let y = 1; y < N - 1; y++) for (let x = 1; x < N - 1; x++) {
      const i = y * N + x, gx = (e[i + 1] - e[i - 1]) / (2 * res), gy = (e[i + N] - e[i - N]) / (2 * res), g = Math.hypot(gx, gy);
      let b = 0; for (let k = 0; k < 8; k++) { const s = (e[i] - e[i + off[k]]) / len[k]; if (s > b) b = s; }
      best[i] = b;
      if (g >= 0.5774 && g <= 1.7321 && trees[i] < RULES.treesOther) // 30 to 60 degrees, not dense trees
        cls[i] = bandOf(e[i] * 3.28084, zone) * 8 + aspectOf(Math.atan2(-gx, gy) * 57.29578);
    }
    const out = new Uint8Array(n), seen = new Uint8Array(n), stack = [], E = new Float32Array(n), src = new Uint8Array(n);
    const nb = Math.ceil(hi - lo) + 2; let cap = n, next = new Int32Array(cap), cell = new Int32Array(cap), at = new Float32Array(cap);
    for (const p of paths) {
      // start zones for this problem, without the tiny patches
      seen.fill(0); const starts = [];
      for (let i = 0; i < n; i++) {
        if (seen[i] || cls[i] === 255 || p.seed[cls[i]] > 2) continue;
        const from = starts.length; seen[i] = 1; stack.push(i);
        while (stack.length) { const c = stack.pop(); starts.push(c);
          for (let k = 0; k < 8; k++) { const q = c + off[k]; if (!seen[q] && cls[q] !== 255 && p.seed[cls[q]] <= 2) { seen[q] = 1; stack.push(q); } } }
        if (starts.length - from < RULES.minPatch) starts.length = from;
      }
      for (let g = 0; g < 3; g++) {
        const tan = Math.tan(p.angles[g] * Math.PI / 180), most = p.head[g], first = new Int32Array(nb).fill(-1); let used = 0;
        const push = (i, v) => {
          if (used === cap) { cap *= 2; const a = new Int32Array(cap), b = new Int32Array(cap), c = new Float32Array(cap); a.set(next); b.set(cell); c.set(at); next = a; cell = b; at = c; }
          const k = Math.max(0, Math.floor(v - lo)); cell[used] = i; at[used] = v; next[used] = first[k]; first[k] = used++;
        };
        E.fill(-1e9);
        for (const i of starts) if (p.seed[cls[i]] <= g) { E[i] = e[i]; src[i] = cls[i]; push(i, e[i]); }
        for (let k = nb - 1; k >= 0; k--) for (let j = first[k]; j >= 0; j = next[j]) { // highest energy first
          const i = cell[j], v = at[j]; if (v < E[i]) continue;
          const x = i % N; if (x < 1 || x >= N - 1 || i < N || i >= n - N) continue;
          const min = best[i] > 0.176 ? best[i] * 0.6 : -0.09; // steeper than 10 degrees: near the fall line only
          for (let q = 0; q < 8; q++) {
            const c = i + off[q]; if ((e[i] - e[c]) / len[q] < min) continue;
            const w = Math.min(v - tan * len[q], e[c] + most); if (w >= e[c] && w > E[c] + 0.01) { E[c] = w; src[c] = src[i]; push(c, w); }
          }
        }
        for (let i = 0; i < n; i++) if (E[i] > -1e8 && 3 - g > out[i] >> 5) out[i] = (3 - g) << 5 | src[i];
      }
    }
    const M = N - 2 * crop, r = new Uint8Array(M * M);
    for (let y = 0; y < M; y++) r.set(out.subarray((y + crop) * N + crop, (y + crop) * N + crop + M), y * M);
    return r;
  }

  // The tour sort. Same rules as classify() in scripts/sort_tours.py; a test compares the two.
  // winds = null means nobody has read them for this forecast, so any aspect may be loaded.
  function classify(t, fc, zone, winds, reactive) {
    const sd = t.slope_deg || {}, avg = sd.avg, mx = sd.max, asp = t.aspects || [], factors = [], manage = [];
    if (avg == null || !asp.length) return { group: 'needs data', factors: ['no slope angle or aspect data yet'], manage: ['fill from a guidebook or your slope-angle map'], worry: null };
    const known = v => v && !/^unconfirmed/i.test(v), tc = (t.tree_cover || '').toLowerCase();
    const treed = !tc.startsWith('unconfirmed') && !tc.includes('open bowl') && /treed|trees|glade|forest|old-growth/.test(tc);
    const e = t.elevation_ft || {}, top = e.top != null ? e.top : e.bottom, bot = e.bottom != null ? e.bottom : e.top;
    const bands = top == null ? null : [top > zone.upperFt && 2, top > zone.middleFt && bot < zone.upperFt && 1, bot < zone.middleFt && 0].filter(b => b !== false);
    let worry = 0;
    for (const p of fc.problems) {
      const on = [2, 1, 0].filter(b => p.where.slice(b * 8, b * 8 + 8).some(Boolean) && (!bands || bands.includes(b)));
      if (on.length && asp.some(a => [0, 1, 2].some(b => p.where[b * 8 + COMPASS.indexOf(a)]))) {
        worry += /^(possible|unlikely)$/.test(p.likelihood) ? 1 : 2;
        factors.push(`${p.name.toLowerCase()} ${p.likelihood} (size ${p.size.join('-')}) on ${asp.join('-')} in the ${on.map(b => BANDS[b]).join('/')} band`);
      }
    }
    const hi = (bands || [2]).filter(b => fc.today[b] >= 3);
    if (hi.length) {
      worry += 1; const n = BANDS[hi[0]], d = DANGER[fc.today[hi[0]]];
      factors.push(bands ? `reaches the ${n} band, rated ${d}` : `elevation unknown; ${d} up high`);
      manage.push(bands ? `keep below the ${n} band or turn around before it` : "confirm the elevation against NWAC's bands");
    }
    const from = {}; (winds || COMPASS).forEach(d => { from[COMPASS[(COMPASS.indexOf(d) + 4) % 8]] = d; });
    const lee = asp.filter(a => from[a]);
    if (lee.length) {
      if (lee.length / asp.length >= .5) worry += treed ? 1 : 2;
      factors.push(!winds ? 'wind directions not read yet, so any aspect may be loaded'
        : (Object.keys(from).length === 8 ? 'shifting winds have loaded slopes on any aspect' : lee.map(a => `${a} is downwind of the ${from[a]} wind`).join('; ')) + ' (possible wind slab near the top)');
      manage.push('check for drifts, stiff wind-packed snow and shooting cracks near the top and on rolls');
    }
    const re = COMPASS.filter(a => asp.includes(a) && (reactive || []).includes(a));
    if (re.length && re.length / asp.length >= .5) {
      worry += 2; factors.push(`faces ${re.join('-')}, where NWAC says the buried weak layer is most reactive`);
      manage.push('hand pits or a small test slope on that aspect before committing');
    }
    if (avg >= 30) { worry += 3; factors.push(`averages ${avg} deg (max ${mx}): avalanche terrain on its own`); }
    else if (mx != null && mx >= 35) {
      worry += mx >= 40 && !treed ? 2 : 1; factors.push(`a ${mx} deg max pitch (averages ${avg})`);
      manage.push(`find the ${mx} deg pitch on your map; go around it or ski it one at a time`, 'keep to the lower-angle lines');
    } else manage.push('keep it low-angle: stay off steeper side slopes');
    if (treed) { worry -= 1; manage.unshift('stay in the trees'); }
    else if (known(t.tree_cover)) factors.push(`open slopes (${t.tree_cover})`);
    else { factors.push('tree cover unconfirmed (may have open patches)'); manage.unshift('check on your map whether you can stay in the trees'); }
    const oh = t.overhead_hazard || '';
    if (/avalanche path|slide path/i.test(oh)) { worry += 2; factors.push('under slide paths: ' + oh); manage.push("cross runouts one at a time and quickly; don't stop or regroup under them"); }
    else if (known(oh)) factors.push('overhead: ' + oh);
    if (known(t.terrain_traps)) { factors.push('terrain traps: ' + t.terrain_traps); manage.push("don't linger in gullies, creeks or runouts"); }
    if (!e.confirmed) factors.push('elevation is an estimate');
    if (fc.problems.some(p => /^(storm|wind)/i.test(p.name))) manage.push("use small test slopes and hand pits");
    return { group: avg >= 30 || worry >= 5 ? 'ruled out' : 'worth a look', factors, manage: [...new Set(manage)], worry };
  }

  // How today's forecast lines up with a tour's aspects and elevation range. Plain facts, no verdict.
  function tourFacts(t, fc, zone) {
    const e = t.elevation_ft || {}, top = e.top != null ? e.top : e.bottom, bot = e.bottom != null ? e.bottom : e.top;
    const known = top != null, bands = known ? [0, 1, 2].filter(b => b >= bandOf(bot, zone) && b <= bandOf(top, zone)) : [0, 1, 2];
    const ft = [`below ${zone.middleFt.toLocaleString('en-US')} ft`, `${zone.middleFt.toLocaleString('en-US')}–${zone.upperFt.toLocaleString('en-US')} ft`, `above ${zone.upperFt.toLocaleString('en-US')} ft`];
    const out = [], asp = (t.aspects || []).map(a => COMPASS.indexOf(a)).filter(i => i >= 0);
    if (known) { const b = bands.reduce((a, x) => fc.today[x] > fc.today[a] ? x : a, bands[0]); out.push(`Danger up to ${DANGER[fc.today[b]]} (${ft[b]})`); }
    else out.push('Elevation not known, so check it against the danger ratings');
    if (!asp.length) out.push('Aspects not known, so today’s problems can’t be matched');
    else {
      const n = out.length;
      for (const p of fc.problems) {
        const a = asp.filter(i => bands.some(b => p.where[b * 8 + i])), b = bands.filter(b => a.some(i => p.where[b * 8 + i]));
        if (a.length) out.push(`${p.name} (${p.likelihood}, size ${p.size.join('–')}) is listed on its ${a.map(i => COMPASS[i]).join(', ')} slopes${known ? `, ${b.map(x => ft[x]).join(' and ')}` : ''}`);
      }
      if (out.length === n) out.push('No listed problem on its aspects and elevation');
    }
    return out;
  }

  const lon2x = (lon, z) => (lon + 180) / 360 * 2 ** z;
  const lat2y = (lat, z) => (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * 2 ** z;
  const metersPerPixel = (y, z) => 40075016.686 / 2 ** z / 256 / Math.cosh(Math.PI * (1 - 2 * y / 2 ** z));
  function inZone(lon, lat, zone) {
    let hit = false; const r = zone.ring;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++)
      if ((r[i][1] > lat) !== (r[j][1] > lat) && lon < (r[j][0] - r[i][0]) * (lat - r[i][1]) / (r[j][1] - r[i][1]) + r[i][0]) hit = !hit;
    return hit;
  }

  const api = { ASPECTS, BANDS, DANGER, RULES, LEVELS, OVER, FAR, COMPASS, SLOPES, ASPECT_COLORS, bandOf, bandEdges, aspectOf, normalize, whereMask, context, score, overhead, tourFacts, classify, lon2x, lat2y, metersPerPixel, inZone };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.AVY = api;
})(typeof window !== 'undefined' ? window : globalThis);
