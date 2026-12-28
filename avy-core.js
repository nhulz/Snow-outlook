// Avalanche map core: pure functions, no DOM, no network. Browser (window.AVY) and Node.
//
// The combined view asks, for each point: does a forecast problem apply on this aspect and
// elevation, how steep is it, is it in dense trees, and is it below steep slopes? These are
// planning rules of thumb, not a stability model. Change the numbers in RULES to tune it.
(function (root) {
  const ASPECTS = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];
  const BANDS = ['lower', 'middle', 'upper'];
  const DANGER = ['No rating', 'Low', 'Moderate', 'Considerable', 'High', 'Extreme'];

  const ZONE = {
    id: 3028, name: 'Snoqualmie Pass', slug: 'snoqualmie-pass',
    // Band edges in feet, from NWAC's zone settings (2,500-4,000 / 4,000-5,500 / 5,500-6,500).
    // Ground below 2,500 ft is treated as lower and above 6,500 ft as upper.
    middleFt: 4000, upperFt: 5500,
    tiles: { z: 13, x0: 1326, x1: 1338, y0: 2862, y1: 2874 },
    ring: [[-121.491871, 47.285201], [-121.697242, 47.352447], [-121.715375, 47.477409], [-121.549362, 47.548125], [-121.528546, 47.546392], [-121.358039, 47.508084], [-121.259412, 47.447932], [-121.238799, 47.418827], [-121.238499, 47.380062], [-121.242619, 47.350096], [-121.228544, 47.31767], [-121.201951, 47.270318], [-121.205979, 47.24566], [-121.227172, 47.21713], [-121.275345, 47.190253], [-121.491871, 47.285201]]
  };

  const RULES = {
    gentle: 25,       // under this, a slope is unlikely to slide itself
    steep: 30, prime: 35,
    treesWind: 50,    // % canopy that lowers concern one step for wind slabs
    treesOther: 70,   // ... and for every other problem
    runout: 25,       // up-angle to start terrain that flags ground as below avalanche slopes
    runoutBig: 20     // same, when the danger is High+ or avalanches could be size 3+
  };

  const LEVELS = [
    { name: 'Gentler ground', hint: 'Under 25°, not close below steep slopes', color: [111, 178, 92] },
    { name: 'Some concern', hint: '25–30° where a problem applies, or steep where none is listed', color: [240, 216, 78] },
    { name: 'More concern', hint: 'Steep with a listed problem. Dense trees lower a slope one step', color: [242, 145, 44] },
    { name: 'High concern', hint: 'Steeper, or a higher danger rating', color: [212, 58, 47] },
    { name: 'Highest concern', hint: '35°+ with a listed problem and Considerable or higher danger', color: [106, 32, 122] }
  ];
  const BELOW = { name: 'Gentle, but below steep slopes', hint: 'An avalanche from above could reach it', color: [196, 72, 40] };

  const SLOPES = [
    { min: 0, label: 'Under 25°', color: [150, 200, 110] }, { min: 25, label: '25–30°', color: [240, 216, 78] },
    { min: 30, label: '30–35°', color: [242, 145, 44] }, { min: 35, label: '35–40°', color: [212, 58, 47] },
    { min: 40, label: '40–45°', color: [142, 48, 140] }, { min: 45, label: 'Over 45°', color: [62, 62, 150] }
  ];
  const ASPECT_COLORS = [[88, 110, 200], [96, 170, 214], [90, 190, 160], [150, 200, 90], [236, 214, 84], [240, 160, 70], [214, 100, 90], [150, 100, 180]];

  const bandOf = ft => ft >= ZONE.upperFt ? 2 : ft >= ZONE.middleFt ? 1 : 0;
  const aspectOf = deg => Math.round((((deg % 360) + 360) % 360) / 45) % 8;

  // avalanche.org product or our saved snapshot -> one shape
  function normalize(raw) {
    if (!raw) return null;
    const live = Array.isArray(raw.danger);
    const day = d => { const x = live ? raw.danger.find(r => r.valid_day === d) : raw.danger && raw.danger[d]; return x ? BANDS.map(b => +x[b] > 0 ? +x[b] : 0) : [0, 0, 0]; };
    const list = (live ? raw.forecast_avalanche_problems : raw.problems) || [];
    return {
      published: raw.published_time || raw.published || null, expires: raw.expires_time || raw.expires || null,
      author: raw.author || '', bottomLine: raw.bottom_line || '',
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

  // Precompute everything that doesn't change from pixel to pixel. pick = problem index or null for all.
  function context(fc, pick) {
    const ps = fc.problems.filter((_, i) => pick == null || i === pick);
    const treeAt = new Array(24).fill(-1);   // canopy % that helps here; -1 = no problem listed
    ps.forEach(p => { const t = /wind slab/i.test(p.name) ? RULES.treesWind : RULES.treesOther;
      p.where.forEach((on, i) => { if (on) treeAt[i] = Math.max(treeAt[i], t); }); });
    // Runout always considers every problem and every band: slides start above and run down.
    const big = Math.max(...fc.today) >= 4 || fc.problems.some(p => p.size.some(s => parseFloat(s) >= 3));
    return { treeAt, danger: fc.today, runout: big ? RULES.runoutBig : RULES.runout };
  }

  // -> level 0..4, plus 8 when gentle ground is below avalanche slopes
  function score(slope, asp, band, canopy, up, ctx) {
    const below = up >= ctx.runout ? 8 : 0;
    if (slope < RULES.gentle) return below;
    const need = ctx.treeAt[band * 8 + asp], d = ctx.danger[band];
    if (need < 0) {
      if (slope < RULES.steep) return below;
      return slope >= RULES.prime && d >= 3 ? 2 : 1;
    }
    let v = slope < RULES.steep ? 1 : slope < RULES.prime ? 2 : 3;
    v += d >= 4 ? 2 : d === 3 ? 1 : d === 1 ? -1 : 0;
    if (canopy >= need) v -= 1;
    v = Math.max(1, Math.min(4, v));
    return v === 1 && slope < RULES.steep ? v + below : v;
  }

  const lon2x = (lon, z) => (lon + 180) / 360 * 2 ** z;
  const lat2y = (lat, z) => (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * 2 ** z;
  const metersPerPixel = (y, z) => 40075016.686 / 2 ** z / 256 / Math.cosh(Math.PI * (1 - 2 * y / 2 ** z));
  function inZone(lon, lat) {
    let hit = false; const r = ZONE.ring;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++)
      if ((r[i][1] > lat) !== (r[j][1] > lat) && lon < (r[j][0] - r[i][0]) * (lat - r[i][1]) / (r[j][1] - r[i][1]) + r[i][0]) hit = !hit;
    return hit;
  }

  const api = { ASPECTS, BANDS, DANGER, ZONE, RULES, LEVELS, BELOW, SLOPES, ASPECT_COLORS, bandOf, aspectOf, normalize, whereMask, context, score, lon2x, lat2y, metersPerPixel, inZone };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.AVY = api;
})(typeof window !== 'undefined' ? window : globalThis);
