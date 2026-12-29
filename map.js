// Avalanche terrain map: loads the NWAC forecast and terrain, shades it, explains a tapped point.
import * as maplibregl from './vendor/maplibre/maplibre-gl.mjs';
const A = window.AVY, $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const plain = h => (new DOMParser().parseFromString(String(h).replace(/<\/(p|li|div)>|<br\s*\/?>/gi, ' '), 'text/html').body.textContent || '').replace(/\s+/g, ' ').trim();
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
const DEM = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
const NWAC = 'https://api.avalanche.org/v2/public/';
const OVERVIEW = 10.4;   // zoomed out past this, zones show their danger rating instead of slope colors
// Places to jump to, [lon, lat]. The first one is where the zone opens.
const PLACES = {
  'snoqualmie-pass': [['Snoqualmie Pass', -121.4138, 47.4235], ['Alpental Valley and Snoqualmie Mountain', -121.425, 47.448], ['Granite Mountain', -121.4815, 47.4176], ['Mount Catherine', -121.4266, 47.3724]],
  'stevens-pass': [['Stevens Pass', -121.0933, 47.745], ['Skyline Lake', -121.0979, 47.7568], ['Lichtenberg Mountain', -121.0909, 47.7879], ['Jim Hill Mountain', -121.0099, 47.7378]],
  'west-slopes-south': [['Crystal Mountain', -121.48, 46.935], ['Paradise', -121.736, 46.786], ['White Pass', -121.3912, 46.6375], ['Chinook Pass', -121.516, 46.8722]],
  'west-slopes-central': [['Mount Pilchuck', -121.7979, 48.058], ['Mount Index', -121.5807, 47.7746], ['Glacier Peak', -121.1139, 48.1119]],
  'west-slopes-north': [['Mt Baker ski area', -121.667, 48.857], ['Artist Point', -121.6926, 48.8464], ['Cascade Pass', -121.059, 48.4676]],
  'east-slopes-north': [['Washington Pass', -120.6475, 48.5255]],
  'east-slopes-central': [['Mission Ridge', -120.41, 47.283], ['Blewett Pass', -120.579, 47.3346]],
  'east-slopes-south': [['Mount Aix', -121.256, 46.795]],
  'olympics': [['Hurricane Ridge', -123.4985, 47.9693]],
  'mt-hood': [['Timberline', -121.711, 45.3311], ['Mt Hood Meadows', -121.665, 45.3318]]
};
const remember = { get() { try { return localStorage.getItem('avy.zone'); } catch (e) { return null; } }, set(v) { try { localStorage.setItem('avy.zone', v); } catch (e) { } } };

let ZONES = [], Z = null, tileIndex = {}, overview = null;
let tours = null, sorted = null, sortNote = null, pins = [], trail = [];
let winds = null, workers = [], jobs = new Map(), jobId = 0;
let fc = null, ctx = null, source = '', view = 'hazard', pick = null, rev = 0, loadedAt = 0, hadForecast = true, map, popup;

// ---------- forecast ----------
const get = async (u, o) => { const r = await fetch(u, o); if (!r.ok) throw new Error(`${r.status} ${u}`); return r.json(); };
const usable = f => f && f.today.some(Boolean);
// Returns the forecast for one zone without touching the page, so a slow answer for a zone
// the person has already left can be dropped.
async function fetchForecast(z) {
  try {
    const f = A.normalize(await get(`${NWAC}product?type=forecast&center_id=NWAC&zone_id=${z.id}`, { cache: 'no-store' }));
    if (usable(f)) return { fc: f, source: 'live' };
  } catch (e) { console.warn('NWAC feed', e); }
  try {
    const f = A.normalize(await get(`data/nwac/forecasts/${z.slug}.json`, { cache: 'no-store' }));
    if (usable(f)) return { fc: f, source: 'saved' };
  } catch (e) { console.warn('saved forecast', e); }
  return { fc: null, source: '' };
}
// The daily tour sort: each tour's group, plus the winds someone read out of the forecast.
// Used only when that sort was made for exactly the forecast on screen.
async function readSort(z, f) {
  if (!f.id || !f.expires) return null;
  const day = new Date(f.expires).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
  try {
    const s = await get(`data/tours/sort_${day}.json`, { cache: 'no-store' });
    const mine = s.results.filter(r => r.zone === z.slug && r.forecast_product === f.id);
    if (!mine.length) return null;
    return { winds: ((s.winds || {})[z.slug] || []).filter(d => A.COMPASS.includes(d)), reactive: (s.reactive || {})[z.slug] || [], notes: (s.notes || {})[z.slug] || [], tours: Object.fromEntries(mine.map(r => [r.id, r])) };
  } catch (e) { return null; }
}
// Tours grouped by map point, because several share one approximate location.
async function loadTours() {
  try {
    const [lib, geo] = await Promise.all([get('data/tours/tours.json'), get('data/tours/tours.geojson')]);
    const info = Object.fromEntries(lib.tours.map(t => [t.id, t])), at = {};
    for (const f of geo.features) {
      const t = info[f.properties.id], k = f.geometry.coordinates.join(); if (!t) continue;
      (at[k] = at[k] || { key: k, lngLat: f.geometry.coordinates, zone: t.zone, name: f.properties.point, trailhead: f.properties.point_kind === 'trailhead', notes: new Set(), tours: [] }).tours.push(t);
      if (f.properties.accuracy) at[k].notes.add(f.properties.accuracy);
    }
    tours = Object.values(at);
  } catch (e) { console.warn('tours', e); tours = []; }
}
let asked = 0;
async function useZone(z) { // -> false if a newer pick overtook this one
  const mine = ++asked;
  $('fcstatus').textContent = `Loading the ${z.name} forecast…`; $('fc').hidden = true;
  const got = await fetchForecast(z);
  if (mine !== asked) return false;
  const day = got.fc ? await readSort(z, got.fc) : null;
  if (mine !== asked) return false;
  Z = z; sortNote = day; winds = day && day.winds; fc = got.fc; source = got.source; pick = null; loadedAt = Date.now();
  ctx = fc ? A.context(fc, null, winds) : null;
  if (!fc && (view === 'hazard' || view === 'overhead')) view = 'slope';
  else if (fc && !hadForecast) view = 'hazard';
  hadForecast = !!fc;
  return true;
}
// Live band edges and the all-zones danger overview. The page works without either.
async function loadCenter() {
  const [c, m] = await Promise.allSettled([get(NWAC + 'avalanche-center/NWAC'), get(NWAC + 'products/map-layer/NWAC', { cache: 'no-store' })]);
  if (c.status === 'fulfilled') for (const z of c.value.zones || []) {
    const mine = ZONES.find(q => q.id === z.id), e = A.bandEdges(z.config && z.config.elevation_band_names);
    if (mine && e) Object.assign(mine, e);
  }
  overview = m.status === 'fulfilled' ? Object.fromEntries((m.value.features || []).map(f => [f.id, +f.properties.danger_level || 0])) : {};
}

// ---------- terrain tiles ----------
const cache = new Map();
function cached(key, make) {
  let p = cache.get(key);
  if (p) cache.delete(key); else { p = make(); p.catch(() => cache.delete(key)); }
  cache.set(key, p);
  if (cache.size > 260) cache.delete(cache.keys().next().value);
  return p;
}
async function pixels(url) {
  const r = await fetch(url); if (!r.ok) throw new Error(`${r.status} ${url}`);
  const b = await createImageBitmap(await r.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(b, 0, 0);
  return g.getImageData(0, 0, 256, 256).data;
}
const dem = (z, x, y) => cached(`d${z}/${x}/${y}`, async () => {
  const d = await pixels(DEM.replace('{z}', z).replace('{x}', x).replace('{y}', y)), e = new Float32Array(65536);
  for (let i = 0, j = 0; i < 65536; i++, j += 4) e[i] = d[j] * 256 + d[j + 1] + d[j + 2] / 256 - 32768;
  return e;
});
// Tree cover and up-angle tiles exist only where NWAC has a zone.
const hasBaked = (x, y) => (tileIndex[x] || []).some(([a, b]) => y >= a && y <= b);
const baked = (x, y) => hasBaked(x, y) ? cached(`b${x}/${y}`, () => Promise.all(['trees', 'below'].map(async k => {
  const d = await pixels(`data/terrain/${k}/${x}/${y}.png`), o = new Uint8Array(65536);
  for (let i = 0; i < 65536; i++) o[i] = d[i * 4];
  return o;
}))) : Promise.resolve(null);

// Slope, aspect, elevation, canopy and up-angle for one z13 or z14 tile.
const analyse = (z, x, y) => cached(`a${z}/${x}/${y}`, async () => {
  const s = z - 13, [e, l, r, u, d, b] = await Promise.all([dem(z, x, y), dem(z, x - 1, y), dem(z, x + 1, y), dem(z, x, y - 1), dem(z, x, y + 1), baked(x >> s, y >> s)]);
  const slope = new Float32Array(65536), asp = new Uint8Array(65536), canopy = new Uint8Array(65536), up = new Uint8Array(65536);
  const ox = (x & ((1 << s) - 1)) * 256, oy = (y & ((1 << s) - 1)) * 256;
  for (let j = 0; j < 256; j++) {
    const k = 1 / (2 * A.metersPerPixel(y + (j + .5) / 256, z));
    for (let i = 0; i < 256; i++) {
      const n = j * 256 + i;
      const gx = ((i < 255 ? e[n + 1] : r[j * 256]) - (i ? e[n - 1] : l[j * 256 + 255])) * k;
      const gy = ((j < 255 ? e[n + 256] : d[i]) - (j ? e[n - 256] : u[65280 + i])) * k;
      slope[n] = Math.atan(Math.hypot(gx, gy)) * 57.29578;
      asp[n] = A.aspectOf(Math.atan2(-gx, gy) * 57.29578);
      if (b) { const q = ((oy + j) >> s) * 256 + ((ox + i) >> s); canopy[n] = b[0][q]; up[n] = b[1][q]; }
    }
  }
  return { e, slope, asp, canopy, up, known: !!b };
});

// Slide paths for one z13 tile, traced with 2.5 km of surroundings so slides from next door count.
const PAD = 192, BLOCK = 256 + 2 * PAD;
const trace = (x, y) => cached(`o${rev}/${x}/${y}`, async () => {
  const c = ctx, zone = { middleFt: Z.middleFt, upperFt: Z.upperFt };
  if (!c.paths.length) return new Uint8Array(65536);
  const e = new Float32Array(BLOCK * BLOCK), trees = new Uint8Array(BLOCK * BLOCK), all = [];
  for (let j = -1; j < 2; j++) for (let i = -1; i < 2; i++) all.push(Promise.all([dem(13, x + i, y + j), baked(x + i, y + j)]).then(([d, b]) => {
    const x0 = PAD + i * 256, y0 = PAD + j * 256, a = Math.max(0, x0), z = Math.min(BLOCK, x0 + 256);
    for (let r = Math.max(0, y0); r < Math.min(BLOCK, y0 + 256); r++) {
      const s = (r - y0) * 256 - x0; e.set(d.subarray(s + a, s + z), r * BLOCK + a); if (b) trees.set(b[0].subarray(s + a, s + z), r * BLOCK + a);
    }
  }));
  await Promise.all(all);
  if (!workers.length) for (let i = 0; i < Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 2) - 1)); i++) {
    const w = new Worker('avy-worker.js');
    w.onmessage = m => { const j = jobs.get(m.data.id); jobs.delete(m.data.id); if (j) j.ok(m.data.r); };
    w.onerror = m => { console.error('worker', m.message); for (const j of jobs.values()) j.no(new Error('worker')); jobs.clear(); };
    workers.push(w);
  }
  return new Promise((ok, no) => {
    const id = ++jobId; jobs.set(id, { ok, no });
    workers[id % workers.length].postMessage({ id, e, trees, N: BLOCK, res: A.metersPerPixel(y + .5, 13), crop: PAD, zone, paths: c.paths }, [e.buffer, trees.buffer]);
  });
});
const isStart = (a, n) => a.slope[n] >= A.RULES.steep && a.slope[n] <= 60 && a.canopy[n] < A.RULES.treesOther && ctx.treeAt[A.bandOf(a.e[n] * 3.28084, Z) * 8 + a.asp[n]] >= 0;
const START = [106, 32, 122];

function paint(a, n, px, py, out, o, over) {
  let c, alpha = 255;
  if (view === 'slope') { let i = A.SLOPES.length - 1; while (a.slope[n] < A.SLOPES[i].min) i--; c = A.SLOPES[i].color; }
  else if (view === 'aspect') { c = A.ASPECT_COLORS[a.asp[n]]; if (a.slope[n] < 8) alpha = 0; }
  else if (view === 'trees') { c = [24, 92, 58]; alpha = a.canopy[n] * 2.4; }
  else if (view === 'overhead') {
    if (isStart(a, n)) c = START;
    else if (over) { c = A.OVER[over].color; alpha = [0, 90, 170, 235][over]; }
    else { c = [0, 0, 0]; alpha = 0; }
  } else {
    const v = A.score(a.slope[n], a.asp[n], A.bandOf(a.e[n] * 3.28084, Z), a.canopy[n], ctx);
    c = A.LEVELS[v].color;
    if (v < 2 && a.slope[n] < A.RULES.steep) {
      if (over) { if (((px + py) & 7) < A.OVER[over].width) c = A.OVER[over].color; }
      else if (!v && a.up[n] >= ctx.far) c = A.FAR.color;
    }
  }
  out[o] = c[0]; out[o + 1] = c[1]; out[o + 2] = c[2]; out[o + 3] = alpha;
}

const zoned = () => view === 'hazard' || view === 'trees' || view === 'overhead';
async function shadeTile(z, x, y) {
  const Z0 = Z;
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d'), img = g.createImageData(256, 256);
  // Coarse terrain makes slopes look gentler than they are, so zoomed-out tiles are always
  // built from z13 pieces rather than from coarse elevation.
  const f = z < 13 ? 1 << (13 - z) : 1, size = 256 / f, pieces = [];
  for (let ty = 0; ty < f; ty++) for (let tx = 0; tx < f; tx++) {
    if (zoned()) { // skip pieces outside the baked area
      const q = z > 13 ? z - 13 : 0, bx = (x * f + tx) >> q, by = (y * f + ty) >> q;
      if (!hasBaked(bx, by)) continue;
    }
    const q = z > 13 ? z - 13 : 0, X = x * f + tx, Y = y * f + ty, m = (1 << q) - 1;
    const traced = view === 'hazard' || view === 'overhead' ? trace(X >> q, Y >> q) : null;
    pieces.push(Promise.all([analyse(Math.max(z, 13), X, Y), traced]).then(([a, t]) => {
      for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
        const px = tx * size + i, py = ty * size + j;
        const sy = j * f + (f >> 1), sx = i * f + (f >> 1);
        paint(a, sy * 256 + sx, px, py, img.data, (py * 256 + px) * 4, t ? t[(((Y & m) * 256 + sy) >> q) * 256 + (((X & m) * 256 + sx) >> q)] >> 5 : 0);
      }
    }));
  }
  await Promise.all(pieces);
  g.putImageData(img, 0, 0);
  if (zoned()) { // this forecast only covers its own zone
    g.globalCompositeOperation = 'destination-in'; g.beginPath();
    Z0.ring.forEach(([lon, lat], i) => g[i ? 'lineTo' : 'moveTo']((A.lon2x(lon, z) - x) * 256, (A.lat2y(lat, z) - y) * 256));
    g.fill();
  }
  return createImageBitmap(c);
}
maplibregl.addProtocol('avy', async p => {
  const [, z, x, y] = p.url.match(/(\d+)\/(\d+)\/(\d+)$/).map(Number);
  return { data: await shadeTile(z, x, y) };
});
const shadeUrl = () => [`avy://${rev}/{z}/{x}/{y}`];
function repaint() { rev++; if (map && map.getSource('shade')) map.getSource('shade').setTiles(shadeUrl()); if (popup) popup.remove(); legend(); }

// ---------- panel ----------
const css = c => `rgb(${c.join(',')})`;
const stripes = k => { const o = A.OVER[k]; return `repeating-linear-gradient(135deg,${css(o.color)} 0 ${o.width}px,${css(A.LEVELS[0].color)} ${o.width}px 8px)`; };
const key = (bg, name, hint) => `<li><i style="background:${bg}"></i><span>${esc(name)}${hint ? `<small>${esc(hint)}</small>` : ''}</span></li>`;
function legend() {
  const far = map && map.getZoom() < OVERVIEW;
  const L = A.LEVELS.map(l => key(css(l.color), l.name, l.hint));
  $('legend').innerHTML = far ? A.DANGER.slice(1).map((n, i) => key(['#50b848', '#fff200', '#f7941e', '#ed1c24', '#231f20'][i], `${i + 1} ${n}`)).join('') + '<li><span><small class="keep">Highest danger rating in each zone. Tap a zone to open it, or zoom in for slopes.</small></span></li>'
    : view === 'hazard' ? [L[0], key(css(A.FAR.color), A.FAR.name, A.FAR.hint), ...[1, 2, 3].map(k => key(stripes(k), A.OVER[k].name, A.OVER[k].hint)), ...L.slice(1)].join('')
    : view === 'overhead' ? key(css(START), 'Start zones', 'Over 30°, on an aspect and elevation with a listed problem, not in dense trees') + [3, 2, 1].map(k => key(css(A.OVER[k].color).replace('rgb', 'rgba').replace(')', `,${[0, .35, .67, .92][k]})`), ['', 'Outer edge of slide paths', 'Within reach', 'Foot of slide paths'][k])).join('')
    : view === 'slope' ? A.SLOPES.map(s => key(css(s.color), s.label)).join('')
    : view === 'aspect' ? A.ASPECTS.map((n, i) => key(css(A.ASPECT_COLORS[i]), `${cap(n)}-facing`)).join('')
    : key('rgba(24,92,58,.95)', 'Dense trees') + key('rgba(24,92,58,.4)', 'Scattered trees') + key('transparent', 'Open, or trees under about 16 ft');
  $('legend').className = view === 'aspect' ? 'two' : '';
  document.querySelectorAll('#views button').forEach(b => b.setAttribute('aria-pressed', b.dataset.view === view));
  document.querySelectorAll('#problems button').forEach(b => b.setAttribute('aria-pressed', String(pick) === b.dataset.p));
}
function rose(where) { // upper band in the middle, like NWAC's
  let s = ''; const R = [[24, 34], [13, 23], [0, 12]];
  where.forEach((on, i) => {
    const [r0, r1] = R[i >> 3], a0 = ((i & 7) * 45 - 112.5) * Math.PI / 180, a1 = a0 + Math.PI / 4;
    const p = (r, a) => `${(36 + r * Math.cos(a)).toFixed(1)} ${(36 + r * Math.sin(a)).toFixed(1)}`;
    s += `<path class="${on ? 'on' : ''}" d="M${p(r0, a0)}L${p(r1, a0)}A${r1} ${r1} 0 0 1 ${p(r1, a1)}L${p(r0, a1)}A${r0} ${r0} 0 0 0 ${p(r0, a0)}"/>`;
  });
  return `<svg viewBox="0 0 72 72" aria-hidden="true">${s}</svg>`;
}
const time = t => new Date(/Z|[+-]\d\d:?\d\d$/.test(t) ? t : t + 'Z').toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/Los_Angeles' });
function drawForecast() {
  if (!fc) {
    $('fcstatus').innerHTML = '<b class="warn">No NWAC forecast loaded.</b> Showing slope angle only.';
    $('fc').hidden = true; document.querySelectorAll('[data-view=hazard],[data-view=overhead]').forEach(b => b.disabled = true); return;
  }
  const old = fc.expires && Date.parse(fc.expires) < Date.now();
  $('fcstatus').innerHTML = (source === 'saved' ? '<b class="warn">The live NWAC feed didn’t load. This is a saved copy.</b> ' : '') +
    (old ? '<b class="warn">This forecast has expired. Don’t use it for today.</b> ' : '') +
    `${source === 'saved' ? 'Issued' : 'Live from NWAC, issued'} ${esc(time(fc.published))}${fc.expires ? `, good until ${esc(time(fc.expires))}` : ''}`;
  const [m, u] = [Z.middleFt, Z.upperFt].map(n => n.toLocaleString()), feet = [`Below ${m} ft`, `${m}–${u} ft`, `Above ${u} ft`];
  $('fc').hidden = false; document.querySelectorAll('[data-view=hazard],[data-view=overhead]').forEach(b => b.disabled = false);
  $('fulllink').href = `https://nwac.us/forecasts/avalanche/${Z.slug}`;
  $('danger').innerHTML = '<tr><th></th><th>Today</th><th>Tomorrow</th></tr>' + [2, 1, 0].map(b => `<tr><th>${feet[b]}</th>${[fc.today[b], fc.tomorrow[b]].map(d => `<td><i class="d${d}">${d || '–'}</i>${A.DANGER[d]}</td>`).join('')}</tr>`).join('');
  const top = Math.max(...fc.problems.flatMap(p => p.size.map(parseFloat)).filter(isFinite), 0);
  $('reach').textContent = (top ? `Slide paths are drawn for avalanches up to size ${top}, the largest NWAC lists${Math.max(...fc.today) >= 4 ? ', and longer because danger is High' : ''}.` : '') +
    (winds && winds.length && fc.problems.some(p => /wind slab/i.test(p.name)) ? (new Set(winds).size === 8 ? ' NWAC says shifting winds could have loaded any aspect, so none is marked fainter.' : ` Winds from the ${winds.join(', ')} load ${ctx.lee.map(i => A.COMPASS[i]).join(', ')} slopes most, so paths below those are marked strongest.`) : '');
  $('bottom').textContent = plain(fc.bottomLine);
  $('problems').innerHTML = (fc.problems.length > 1 ? '<button data-p="null">All problems together</button>' : '') + fc.problems.map((p, i) =>
    `<button data-p="${fc.problems.length > 1 ? i : 'null'}">${rose(p.where)}<span><b>${esc(p.name)}</b><small>${esc(cap(p.likelihood))}, size ${esc(p.size.join('–'))}</small></span></button>`).join('') || '<p>No avalanche problems listed.</p>';
}

// ---------- tours ----------
// The panel is a list, with pages on top of it: a pin's tours, or one tour. trail holds the open pages.
const GROUPS = { 'worth a look': ['look', 'Worth a look'], 'needs data': ['data', 'Needs data'], 'ruled out': ['out', 'Ruled out today'] };
const vague = v => !v || /^unconfirmed/i.test(v), deg = s => cap(s).replace(/(\d+) deg\b/g, '$1°'), many = n => `${n} ${n === 1 ? 'tour' : 'tours'}`;
const items = a => `<ul>${a.map(x => `<li>${esc(deg(x))}</li>`).join('')}</ul>`;
const here = () => (tours || []).filter(p => p.zone === Z.slug), placeOf = id => tours.find(p => p.tours.some(t => t.id === id));
const expired = () => fc && fc.expires && Date.parse(fc.expires) < Date.now();
// A sort someone made from the forecast text wins. Otherwise apply the same rules to the live forecast.
function sortTours() {
  sorted = !fc || expired() || !tours ? null : Object.fromEntries(here().flatMap(p => p.tours).map(t =>
    [t.id, (sortNote && sortNote.tours[t.id]) || A.classify(t, fc, Z, sortNote && sortNote.winds, sortNote && sortNote.reactive)]));
}
const meta = t => { const d = t.slope_deg || {}; return [(t.aspects || []).join('-') || 'Aspect unknown', d.avg != null ? `avg ${d.avg}°, max ${d.max}°` : 'slope angle unknown'].join(' · '); };
const row = (t, tag) => { const g = tag && sorted && GROUPS[sorted[t.id].group]; return `<li><button type="button" data-tour="${esc(t.id)}"><span><b>${esc(t.name)}</b><small>${esc(meta(t))}</small></span>${g ? `<em class="tag ${g[0]}" style="font-style:normal">${g[1]}</em>` : ''}</button></li>`; };
const list = (a, tag) => `<ul class="list">${a.map(t => row(t, tag)).join('')}</ul>`;
const said = () => sorted && sortNote && sortNote.notes.length ? sortNote.notes.map(n => `<p class="said"><b>NWAC reported:</b> ${esc(n)}</p>`).join('') : '';
function drawHome() {
  const all = here().flatMap(p => p.tours);
  if (!all.length) {
    const other = [...new Set((tours || []).map(p => p.zone))].map(s => ZONES.find(z => z.slug === s)).filter(Boolean);
    $('tourhome').innerHTML = `<p>No tours saved for ${esc(Z.name)} yet.</p>${other.map(z => `<p><button type="button" data-zone="${z.slug}">See ${esc(z.name)} tours</button></p>`).join('')}`; return;
  }
  const by = g => all.filter(t => sorted[t.id].group === g).sort((a, b) => sorted[a.id].worry - sorted[b.id].worry || ((a.slope_deg || {}).avg || 0) - ((b.slope_deg || {}).avg || 0));
  const w = sortNote && sortNote.winds;
  $('tourhome').innerHTML = (sorted ? (() => {
    const inn = by('worth a look'), data = by('needs data'), out = by('ruled out');
    const wind = !w || !w.length ? 'Nobody has read today’s wind directions yet, so any aspect counts as possibly loaded.' : new Set(w).size === 8 ? 'Shifting winds, so any aspect counts as possibly loaded.' : `Winds from the ${w.join(', ')}.`;
    return `<p class="mut">${esc(Z.name)}, ${fc.expires ? `good until ${esc(time(fc.expires))}` : 'today'}. Fewest concerns first. ${wind}</p>${said()}
     <h3 class="group">Worth a look <small>${inn.length}</small></h3>${inn.length ? `<p class="mut">These passed the first cut. Every one still has risk to weigh.</p>${list(inn)}` : '<p>Nothing passes the first cut today.</p>'}
     ${out.length ? `<details><summary>Ruled out today (${out.length})</summary>${list(out)}</details>` : ''}${data.length ? `<details><summary>Needs data (${data.length})</summary><p class="mut">Slope angle or aspect is missing, so these can’t be sorted.</p>${list(data)}</details>` : ''}`;
  })() : `<p><b class="warn">Not sorted.</b> ${fc ? 'This forecast has expired.' : 'No NWAC forecast loaded.'}</p>${list(all)}`) +
    `<label class="check" style="margin-top:14px"><input id="showtours" type="checkbox"${showPin ? ' checked' : ''}> Show tour pins on the map</label>`;
}
let showPin = true, homeTop = 0;
function tourPage(t) {
  const s = sorted && sorted[t.id], g = s && GROUPS[s.group], d = t.slope_deg || {}, e = t.elevation_ft || {}, p = placeOf(t.id), a = t.access || {}, n = x => x.toLocaleString();
  const facts = [['Faces', (t.aspects || []).join(', ') || 'Unknown'], ['Slope', d.avg != null ? `${d.avg}° average, ${d.max}° max` : 'Unknown'],
    ['Elevation', e.top != null && e.bottom != null ? `${n(e.bottom)}–${n(e.top)} ft${e.confirmed ? '' : ' (estimate)'}` : 'Unknown'], ['Vertical', t.vert_ft && `${n(t.vert_ft)} ft`], ['Length', t.length_mi && `${t.length_mi} mi`]].filter(f => f[1]);
  const terrain = [['Trees', t.tree_cover], ['Overhead', !s && t.overhead_hazard], ['Terrain traps', !s && t.terrain_traps], ['Steeper nearby', t.steeper_nearby]].filter(([, v]) => !vague(v)).map(([k, v]) => `${k}: ${v}`);
  const way = [a.trailhead, a.approach].filter(v => !vague(v)), more = p.tours.filter(o => o !== t);
  return `<h3>${esc(t.name)}</h3>${g ? `<span class="tag ${g[0]}">${g[1]}</span>` : ''}
   <dl>${facts.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl>${t.beginner_note ? `<p>${esc(t.beginner_note)}</p>` : ''}
   ${s ? `${said()}<h4>In play</h4>${items(s.group === 'needs data' ? s.factors : [A.tourFacts(t, fc, Z)[0], ...s.factors])}<h4>Ways to manage</h4>${items(s.manage)}` : ''}
   ${terrain.length ? `<h4>Terrain</h4>${items(terrain)}` : ''}${way.length ? `<h4>Getting there</h4>${way.map(v => `<p>${esc(v)}</p>`).join('')}` : ''}
   <p class="mut" style="margin-top:12px">${(t.unconfirmed || []).length ? `Still to confirm: ${esc(t.unconfirmed.join(', ').replace(/_/g, ' '))}. ` : ''}Pin is approximate: ${esc([...p.notes].join('; '))}.</p>
   ${more.length ? `<h4>Also at this pin</h4>${list(more, true)}` : ''}`;
}
function drawTrail(focus) {
  const top = trail[trail.length - 1], under = trail[trail.length - 2], was = $('tourhome').hidden;
  if (top && !was) homeTop = $('tourhome').scrollTop;
  $('tourhome').hidden = !!top; $('tourdetail').hidden = $('tourbar').hidden = !top;
  if (top) {
    $('tourback').textContent = under && under.place ? `‹ ${under.place.name}` : under ? `‹ ${under.tour.name}` : '‹ All tours';
    $('tourdetail').innerHTML = top.tour ? tourPage(top.tour) : `<h3>${esc(top.place.name)}</h3><p class="mut">${many(top.place.tours.length)} at this pin. It’s approximate.</p>${said()}${list(top.place.tours.slice().sort((a, b) => sorted ? rank(a) - rank(b) : 0), true)}`;
    $('tourdetail').scrollTop = 0;
    if (focus) $('tourdetail').focus({ preventScroll: true });
  } else if (was) $('tourhome').scrollTop = homeTop;
  const at = top && (top.place || placeOf(top.tour.id)).key;
  pins.forEach(p => p.getElement().classList.toggle('on', p.key === at));
}
const rank = t => Object.keys(GROUPS).indexOf(sorted[t.id].group) * 100 + (sorted[t.id].worry || 0);
function drawTours() { // new zone or new forecast: keep the open page if it still belongs here
  if (trail.some(s => (s.place || placeOf(s.tour.id)).zone !== Z.slug)) { trail = []; homeTop = 0; }
  drawHome(); drawPins(); drawTrail();
}
function drawPins() {
  pins.forEach(p => p.remove()); pins = [];
  if (!map || !showPin) return;
  for (const p of here()) {
    const el = document.createElement('button'), n = sorted ? p.tours.filter(t => sorted[t.id].group === 'worth a look').length : 0; el.type = 'button';
    el.className = `pin${sorted && !n ? ' none' : ''}`; el.textContent = p.tours.length; el.title = p.name;
    el.setAttribute('aria-label', `${p.name}: ${many(p.tours.length)}${sorted ? `, ${n} worth a look` : ''}`);
    el.addEventListener('click', e => { e.stopPropagation(); if (popup) popup.remove(); open(p.tours.length > 1 ? { place: p } : { tour: p.tours[0] }, true); });
    const m = new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat(p.lngLat).addTo(map); m.key = p.key; pins.push(m);
  }
  showPins();
}
const showPins = () => { const far = map.getZoom() < OVERVIEW; pins.forEach(p => { p.getElement().hidden = far; }); };
function open(step, fresh) {
  if (fresh) trail = [];
  trail.push(step);
  if (phone.matches) { if (size !== 'half') setSize('half', false); goPage('tourpanel'); } else if (panel.classList.contains('fold')) foldTours(false);
  drawTrail(true);
}
function openTour(id) {
  const p = placeOf(id), t = p.tours.find(x => x.id === id); if (popup) popup.remove();
  open({ tour: t }, false);
  if (map) map.easeTo({ center: p.lngLat, zoom: Math.max(map.getZoom(), 13), padding: pad(), duration: still.matches ? 0 : 700 });
}
$('tourpanel').addEventListener('click', e => {
  const z = e.target.closest('[data-zone]'), b = e.target.closest('[data-tour]');
  if (z) switchZone(ZONES.find(q => q.slug === z.dataset.zone)); else if (b) openTour(b.dataset.tour);
});
$('tourpanel').addEventListener('change', e => { if (e.target.id === 'showtours') { showPin = e.target.checked; drawPins(); } });
$('tourback').addEventListener('click', () => {
  const left = trail.pop(); drawTrail(trail.length > 0);
  if (!trail.length) { const b = left.tour && $('tourhome').querySelector(`[data-tour="${CSS.escape(left.tour.id)}"]`); if (b && b.offsetParent) b.focus({ preventScroll: true }); }
});
// Phone: Forecast and Tours sit side by side in the sheet. Swipe, or use the tabs.
let page = 'main';
const markPage = () => document.querySelectorAll('#tabs button').forEach(b => b.setAttribute('aria-pressed', b.dataset.page === page));
function goPage(id, smooth = true) { page = id; markPage(); $('pages').scrollTo({ left: id === 'main' ? 0 : $('pages').clientWidth, behavior: smooth && !still.matches ? 'smooth' : 'auto' }); }
$('tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { if (size === 'peek') setSize('half'); goPage(b.dataset.page); } });
let settle; $('pages').addEventListener('scroll', () => { clearTimeout(settle); settle = setTimeout(() => { if (phone.matches) { page = $('pages').scrollLeft > $('pages').clientWidth / 2 ? 'tourpanel' : 'main'; markPage(); } }, 90); });
function foldTours(f, move = true) {
  panel.classList.toggle('fold', f); $('tourfold').textContent = f ? 'Show' : 'Hide'; $('tourfold').setAttribute('aria-expanded', !f);
  if (map && move) map.easeTo({ padding: pad(), duration: still.matches ? 0 : 250 });
}
$('tourfold').addEventListener('click', () => foldTours(!panel.classList.contains('fold')));

// ---------- tap a point ----------
function reveal(tries = 6) { // tilted ground doesn't pan pixel for pixel, so check again after moving
  const r = popup && popup.getElement() && popup.getElement().getBoundingClientRect(); if (!r) return;
  const left = phone.matches ? 8 : 374, right = innerWidth - (phone.matches ? 8 : panel.classList.contains('fold') ? 60 : 404), top = 60;
  const dx = r.left < left ? r.left - left : r.right > right ? r.right - right : 0, dy = r.top < top ? r.top - top : 0;
  if (!tries || Math.abs(dx) + Math.abs(dy) < 2) return;
  map.once('moveend', () => reveal(tries - 1));
  map.panBy([dx, dy], { duration: still.matches ? 0 : 200 });
}
const cover = t => t >= 90 ? 'Over 90%' : t < 10 ? 'Under 10%' : `${t}–${{ 10: 25, 25: 50, 50: 70, 70: 90 }[t]}%`;
const zoneAt = p => ZONES.find(z => A.inZone(p.lng, p.lat, z));
async function inspect(lngLat) {
  const { lng, lat } = lngLat, X = A.lon2x(lng, 14), Y = A.lat2y(lat, 14), x = Math.floor(X), y = Math.floor(Y);
  const from = Z;
  popup = popup || new maplibregl.Popup({ anchor: 'bottom', maxWidth: '300px', focusAfterOpen: false });
  popup.setLngLat(lngLat).setHTML('Checking…').addTo(map);
  let a; try { a = await analyse(14, x, y); } catch (e) { popup.setHTML('Terrain didn’t load here. Try again.'); return; }
  if (from !== Z) return;
  const n = Math.floor((Y - y) * 256) * 256 + Math.floor((X - x) * 256);
  const slope = a.slope[n], asp = a.asp[n], ft = a.e[n] * 3.28084, band = A.bandOf(ft, Z), tree = a.canopy[n], up = a.up[n];
  const facts = `<dl><dt>Slope</dt><dd>${Math.round(slope)}°</dd><dt>Faces</dt><dd>${slope < 5 ? 'Flat' : cap(A.ASPECTS[asp])}</dd><dt>Elevation</dt><dd>${(Math.round(ft / 10) * 10).toLocaleString()} ft</dd>${a.known ? `<dt>Tree cover</dt><dd>${cover(tree)}</dd>` : ''}</dl>`;
  const at = zoneAt(lngLat);
  if (at !== Z || !ctx) {
    popup.setHTML(facts + (at && at !== Z ? `<p>This is in the <b>${esc(at.name)}</b> zone, which has its own forecast.</p><button type="button" data-zone="${esc(at.slug)}">Switch to ${esc(at.name)}</button>`
      : `<p>${ctx ? 'Outside NWAC’s forecast zones.' : 'No forecast loaded.'}</p>`)); reveal(); return;
  }
  let t = 0; try { t = (await trace(x >> 1, y >> 1))[Math.floor((Y / 2 - (y >> 1)) * 256) * 256 + Math.floor((X / 2 - (x >> 1)) * 256)]; } catch (e) { popup.setHTML('Slide paths didn’t load here. Try again.'); return; }
  if (from !== Z) return;
  const v = A.score(slope, asp, band, tree, ctx), over = t >> 5, gentle = v < 2 && slope < A.RULES.steep, sb = (t & 31) >> 3;
  const lv = gentle && over ? { ...A.OVER[over], bg: stripes(over) } : gentle && !v && up >= ctx.far ? { ...A.FAR, bg: css(A.FAR.color) } : { ...A.LEVELS[v], bg: css(A.LEVELS[v].color) };
  const hits = fc.problems.filter((p, i) => (pick == null || i === pick) && p.where[band * 8 + asp]);
  const why = [`Danger is <b>${A.DANGER[fc.today[band]]}</b> at this elevation.`];
  if (hits.length) why.push(`<b>${hits.map(p => esc(p.name)).join(' and ')}</b> ${hits.length > 1 ? 'are' : 'is'} listed for this aspect and elevation${slope < A.RULES.gentle ? ', but the slope is probably too gentle to slide itself' : ''}.`);
  else why.push(`${pick == null ? 'No problem is' : 'The selected problem isn’t'} listed for this aspect and elevation.`);
  if (hits.length && slope >= A.RULES.gentle) why.push(tree >= ctx.treeAt[band * 8 + asp] ? 'Dense trees lower the concern a step. They don’t rule out a slide.' : tree >= 25 ? 'The trees here are too open to count on.' : 'Open ground, no help from trees.');
  const where = [`below ${Z.middleFt.toLocaleString()} ft`, `at ${Z.middleFt.toLocaleString()}–${Z.upperFt.toLocaleString()} ft`, `above ${Z.upperFt.toLocaleString()} ft`][sb];
  if (over && !isStart(a, n)) why.push(`<b>${['', 'This is at the outer edge of', 'This is within', 'This is at the foot of'][over]} slide paths</b> from ${A.ASPECTS[t & 7]}-facing slopes ${where}.`);
  else if (!over && up >= ctx.far && slope < A.RULES.steep) why.push('Steep slopes sit above, but this is past how far today’s listed avalanches are expected to run, or those slopes have no listed problem. A bigger slide could still reach it.');
  popup.setHTML(`<h3><i style="background:${lv.bg}"></i>${lv.name}</h3>${facts}<p>${why.join(' ')}</p>`); reveal();
}

// ---------- map ----------
const start = z => { const p = (PLACES[z.slug] || [])[0]; return z.slug === 'snoqualmie-pass' ? [-121.425, 47.437] : p ? [p[1], p[2]] : z.ring[0]; };
const outlines = () => ({ type: 'FeatureCollection', features: ZONES.map(z => ({ type: 'Feature', properties: { on: z === Z, danger: (overview && overview[z.id]) || 0 }, geometry: { type: 'Polygon', coordinates: [z.ring] } })) });
function showZone() {
  $('zone').value = Z.slug; document.title = `${Z.name} avalanche terrain map`;
  $('places').innerHTML = '<option value="">Go to a place…</option>' + (PLACES[Z.slug] || []).map(([n, a, b]) => `<option value="${a},${b}">${esc(n)}</option>`).join('');
  sortTours(); drawForecast(); drawTours(); repaint();
  if (map && map.getSource('zones')) map.getSource('zones').setData(outlines());
}
async function switchZone(z, move = true) {
  if (popup) popup.remove();
  $('zone').value = z.slug;
  if (!await useZone(z)) return;
  remember.set(z.slug); history.replaceState(null, '', `?zone=${z.slug}`);
  $('scroll').scrollTop = 0; showZone();
  if (move && map) map.jumpTo({ center: start(z), zoom: 12.6 });
}
function startMap() {
  map = new maplibregl.Map({
    container: 'map', center: start(Z), zoom: 12.6, pitch: 55, bearing: -20, minZoom: 6.5, maxZoom: 16.5, maxPitch: 75,
    maxBounds: [[-126, 44.2], [-118.2, 50]], attributionControl: { compact: true },
    style: {
      version: 8,
      sources: {
        topo: { type: 'raster', tiles: ['https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/{z}/{y}/{x}'], tileSize: 256, maxzoom: 16, attribution: 'Map: USGS The National Map' },
        dem: { type: 'raster-dem', tiles: [DEM], encoding: 'terrarium', tileSize: 256, maxzoom: 14, attribution: 'Elevation: AWS Terrain Tiles, USGS 3DEP' },
        hill: { type: 'raster-dem', tiles: [DEM], encoding: 'terrarium', tileSize: 256, maxzoom: 14 },
        shade: { type: 'raster', tiles: shadeUrl(), tileSize: 256, minzoom: 11, maxzoom: 14, attribution: 'Tree cover: Meta and World Resources Institute, CC BY 4.0 · Forecast: NWAC' },
        zones: { type: 'geojson', data: outlines() }
      },
      layers: [
        { id: 'bg', type: 'background', paint: { 'background-color': '#dfe4e0' } },
        { id: 'topo', type: 'raster', source: 'topo', paint: { 'raster-saturation': -0.55 } },
        { id: 'hill', type: 'hillshade', source: 'hill', paint: { 'hillshade-exaggeration': 0.5, 'hillshade-shadow-color': '#1b2a36' } },
        { id: 'shade', type: 'raster', source: 'shade', minzoom: OVERVIEW, paint: { 'raster-opacity': 0.6, 'raster-fade-duration': 0 } },
        { id: 'danger', type: 'fill', source: 'zones', maxzoom: OVERVIEW, paint: { 'fill-color': ['match', ['get', 'danger'], 1, '#50b848', 2, '#fff200', 3, '#f7941e', 4, '#ed1c24', 5, '#231f20', '#aab4bc'], 'fill-opacity': 0.5 } },
        { id: 'others', type: 'line', source: 'zones', paint: { 'line-color': '#12324a', 'line-width': 1, 'line-opacity': 0.7 } },
        { id: 'zone', type: 'line', source: 'zones', filter: ['==', ['get', 'on'], true], paint: { 'line-color': '#12324a', 'line-width': 3, 'line-dasharray': [3, 2] } }
      ],
      terrain: { source: 'dem', exaggeration: 1 }
    }
  });
  window.avyMap = map;
  map.setPadding(pad());
  if (phone.matches) map.once('load', () => { const a = document.querySelector('.maplibregl-ctrl-attrib'); a.classList.remove('maplibregl-compact-show'); a.removeAttribute('open'); });
  map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
  map.addControl(new maplibregl.GeolocateControl({ positionOptions: { enableHighAccuracy: true } }), 'top-right');
  map.addControl(new maplibregl.ScaleControl({ unit: 'imperial' }), 'bottom-right');
  map.on('click', e => {
    if (map.getZoom() >= OVERVIEW) { inspect(e.lngLat); return; }
    const z = zoneAt(e.lngLat); if (z) switchZone(z); // overview: a tap picks the zone
  });
  let far = false;
  map.on('zoom', () => { const f = map.getZoom() < OVERVIEW; if (f !== far) { far = f; if (f && popup) popup.remove(); legend(); showPins(); } });
  let failed = false;
  map.on('error', e => { console.warn(e.error || e); if (!failed) { failed = true; $('maperr').hidden = false; } });
}

$('zone').addEventListener('change', e => switchZone(ZONES.find(z => z.slug === e.target.value)));
$('map').addEventListener('click', e => { const b = e.target.closest('[data-zone]'); if (b) switchZone(ZONES.find(z => z.slug === b.dataset.zone), false); });
$('views').addEventListener('click', e => { const b = e.target.closest('button'); if (b && !b.disabled) { view = b.dataset.view; repaint(); } });
$('problems').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; pick = b.dataset.p === 'null' ? null : +b.dataset.p; ctx = A.context(fc, pick, winds); if (view !== 'overhead') view = 'hazard'; repaint(); });
$('strength').addEventListener('input', e => map && map.setPaintProperty('shade', 'raster-opacity', e.target.value / 100));
$('tilt').addEventListener('click', () => { const flat = map.getPitch() > 5; map.easeTo({ pitch: flat ? 0 : 55, bearing: flat ? 0 : -20 }); });
$('places').addEventListener('change', e => { if (!e.target.value) return; const [lon, lat] = e.target.value.split(',').map(Number); map.flyTo({ center: [lon, lat], zoom: 13.6 }); e.target.value = ''; });

// ---------- floating panel ----------
// Phone: a sheet with three sizes. "half" leaves a square of map above it. Desktop: a card that folds.
const phone = matchMedia('(max-width:760px)'), panel = $('panel'), still = matchMedia('(prefers-reduced-motion:reduce)');
let size = 'half';
const sizes = () => {
  const h = innerHeight, peek = $('pages').offsetTop + $('scroll').offsetTop - $('main').offsetTop;
  return { peek, half: Math.max(peek + 90, Math.min(h * .58, Math.max(h * .4, h - innerWidth))), tall: h - 70 };
};
// Keep the map's working center in the part you can see.
const pad = () => phone.matches ? { top: 0, right: 0, left: 0, bottom: Math.min(sizes()[size], sizes().half) }
  : { top: 0, right: panel.classList.contains('fold') ? 0 : 344, bottom: 0, left: size === 'peek' ? 0 : 364 };
function setSize(s, move = true) {
  size = s; panel.classList.toggle('peek', s === 'peek');
  if (phone.matches) document.documentElement.style.setProperty('--sheet', `${Math.round(sizes()[s])}px`);
  $('fold').textContent = s === 'peek' ? 'Show' : 'Hide'; $('fold').setAttribute('aria-expanded', s !== 'peek');
  if (s === 'peek') $('scroll').scrollTop = 0;
  if (phone.matches) goPage(page, false);
  if (map && move) { map.once('moveend', () => reveal()); map.easeTo({ padding: pad(), duration: still.matches ? 0 : 250 }); }
}
$('fold').addEventListener('click', () => setSize(size === 'peek' ? 'half' : 'peek'));
let drag = null;
const startDrag = e => { if (!phone.matches || e.button || e.target.closest('select')) return; drag = { y: e.clientY, h: panel.offsetHeight, moved: false, t: e.timeStamp, last: e.clientY, v: 0 }; e.currentTarget.setPointerCapture(e.pointerId); };
const moveDrag = e => {
  if (!drag) return;
  const dy = drag.y - e.clientY; if (Math.abs(dy) > 5) drag.moved = true;
  if (!drag.moved) return;
  if (e.timeStamp > drag.t) drag.v = (drag.last - e.clientY) / (e.timeStamp - drag.t);
  drag.t = e.timeStamp; drag.last = e.clientY;
  panel.classList.add('drag');
  const z = sizes(); document.documentElement.style.setProperty('--sheet', `${Math.max(z.peek, Math.min(z.tall, drag.h + dy))}px`);
};
const endDrag = e => {
  if (!drag) return; const d = drag; drag = null; panel.classList.remove('drag');
  if (!d.moved) { if (e.type === 'pointerup') setSize(size === 'half' ? 'tall' : 'half'); return; } // a tap
  const z = sizes(), v = e.timeStamp - d.t < 80 ? d.v : 0, h = panel.offsetHeight + v * 180; // a flick carries on
  setSize(Object.keys(z).sort((a, b) => Math.abs(z[a] - h) - Math.abs(z[b] - h))[0]);
};
for (const el of [$('grab'), panel.querySelector('header')]) {
  el.addEventListener('pointerdown', startDrag); el.addEventListener('pointermove', moveDrag);
  el.addEventListener('pointerup', endDrag); el.addEventListener('pointercancel', endDrag);
}
$('grab').addEventListener('keydown', e => {
  const o = ['peek', 'half', 'tall'], i = o.indexOf(size);
  const n = e.key === 'ArrowUp' ? i + 1 : e.key === 'ArrowDown' ? i - 1 : e.key === 'Enter' || e.key === ' ' ? (i + 1) % 3 : null;
  if (n != null) { e.preventDefault(); setSize(o[Math.max(0, Math.min(2, n))]); }
});
addEventListener('resize', () => setSize(!phone.matches && size === 'tall' ? 'half' : size));

// A tab left open must not keep showing yesterday's forecast.
document.addEventListener('visibilitychange', async () => {
  if (document.hidden || !Z || Date.now() - loadedAt < 30 * 60e3) return;
  await loadCenter(); if (await useZone(Z)) showZone();
});

[ZONES, tileIndex] = await Promise.all([get('data/nwac/zones.json'), get('data/terrain/index.json')]);
$('zone').innerHTML = ZONES.map(z => `<option value="${esc(z.slug)}">${esc(z.name)}</option>`).join('');
const bySlug = s => ZONES.find(z => z.slug === s);
Z = bySlug(new URLSearchParams(location.search).get('zone')) || bySlug(remember.get()) || bySlug('snoqualmie-pass');
const center = loadCenter(), lib = loadTours();
await Promise.all([useZone(Z), lib]);
await Promise.race([center, new Promise(r => setTimeout(r, 4000))]);
showZone();
if (!overview) center.then(showZone); // slow feed: fill in the overview and any changed band edges
setSize('half', false); markPage(); if (!phone.matches && innerWidth < 1100) foldTours(true, false);
try { startMap(); drawTours(); } catch (e) { console.error(e); $('map').innerHTML = '<p class="nomap">This map needs WebGL, which isn’t available in this browser.</p>'; }
