// Avalanche terrain map: loads the NWAC forecast and terrain, shades it, explains a tapped point.
import * as maplibregl from './vendor/maplibre/maplibre-gl.mjs';
const A = window.AVY, Z = A.ZONE, $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const plain = h => (new DOMParser().parseFromString(String(h).replace(/<\/(p|li|div)>|<br\s*\/?>/gi, ' '), 'text/html').body.textContent || '').replace(/\s+/g, ' ').trim();
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
const DEM = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
const API = `https://api.avalanche.org/v2/public/product?type=forecast&center_id=NWAC&zone_id=${Z.id}`;

let fc = null, ctx = null, source = '', view = 'hazard', pick = null, rev = 0, loadedAt = 0, map, popup;

// ---------- forecast ----------
async function loadForecast() {
  loadedAt = Date.now(); fc = null; ctx = null;
  const get = async u => { const r = await fetch(u, { cache: 'no-store' }); if (!r.ok) throw new Error(r.status); return r.json(); };
  const usable = f => f && f.today.some(Boolean);
  try {
    const f = A.normalize(await get(API));
    if (usable(f)) { fc = f; source = 'live'; }
  } catch (e) { console.warn('NWAC feed', e); }
  if (!fc) try {
    const f = A.normalize(await get(`data/nwac/forecasts/${Z.slug}.json`));
    if (usable(f)) { fc = f; source = 'saved'; }
  } catch (e) { console.warn('saved forecast', e); }
  if (fc) ctx = A.context(fc, pick); else view = 'slope';
}

// ---------- terrain tiles ----------
const cache = new Map();
function cached(key, make) {
  let p = cache.get(key);
  if (p) cache.delete(key); else { p = make(); p.catch(() => cache.delete(key)); }
  cache.set(key, p);
  if (cache.size > 500) cache.delete(cache.keys().next().value);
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
const baked = (x, y) => {
  const t = Z.tiles;
  if (x < t.x0 || x > t.x1 || y < t.y0 || y > t.y1) return Promise.resolve(null);
  return cached(`b${x}/${y}`, () => pixels(`data/terrain/snoqualmie/${t.z}/${x}/${y}.png`));
};

// Slope, aspect, elevation, canopy and up-angle for one z13 or z14 tile.
const analyse = (z, x, y) => cached(`a${z}/${x}/${y}`, async () => {
  const s = z - 13, [e, l, r, u, d, b] = await Promise.all([dem(z, x, y), dem(z, x - 1, y), dem(z, x + 1, y), dem(z, x, y - 1), dem(z, x, y + 1), baked(x >> s, y >> s)]);
  const slope = new Float32Array(65536), asp = new Float32Array(65536), canopy = new Uint8Array(65536), up = new Uint8Array(65536);
  const ox = (x & ((1 << s) - 1)) * 256, oy = (y & ((1 << s) - 1)) * 256;
  for (let j = 0; j < 256; j++) {
    const k = 1 / (2 * A.metersPerPixel(y + (j + .5) / 256, z));
    for (let i = 0; i < 256; i++) {
      const n = j * 256 + i;
      const gx = ((i < 255 ? e[n + 1] : r[j * 256]) - (i ? e[n - 1] : l[j * 256 + 255])) * k;
      const gy = ((j < 255 ? e[n + 256] : d[i]) - (j ? e[n - 256] : u[65280 + i])) * k;
      slope[n] = Math.atan(Math.hypot(gx, gy)) * 57.29578;
      asp[n] = (Math.atan2(-gx, gy) * 57.29578 + 360) % 360;
      if (b) { const q = (((oy + j) >> s) * 256 + ((ox + i) >> s)) * 4; canopy[n] = b[q]; up[n] = b[q + 1]; }
    }
  }
  return { e, slope, asp, canopy, up, known: !!b };
});

function paint(a, n, px, py, out, o) {
  let c, alpha = 255;
  if (view === 'slope') { let i = A.SLOPES.length - 1; while (a.slope[n] < A.SLOPES[i].min) i--; c = A.SLOPES[i].color; }
  else if (view === 'aspect') { c = A.ASPECT_COLORS[A.aspectOf(a.asp[n])]; if (a.slope[n] < 8) alpha = 0; }
  else if (view === 'trees') { c = [24, 92, 58]; alpha = a.canopy[n] * 2.4; }
  else {
    const v = A.score(a.slope[n], A.aspectOf(a.asp[n]), A.bandOf(a.e[n] * 3.28084), a.canopy[n], a.up[n], ctx);
    c = v & 8 && ((px + py) & 7) < 3 ? A.BELOW.color : A.LEVELS[v & 7].color;
  }
  out[o] = c[0]; out[o + 1] = c[1]; out[o + 2] = c[2]; out[o + 3] = alpha;
}

async function shadeTile(z, x, y) {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d'), img = g.createImageData(256, 256);
  // Coarse terrain makes slopes look gentler than they are, so zoomed-out tiles are always
  // built from z13 pieces rather than from coarse elevation.
  const f = z < 13 ? 1 << (13 - z) : 1, size = 256 / f, jobs = [];
  for (let ty = 0; ty < f; ty++) for (let tx = 0; tx < f; tx++) {
    if (view === 'hazard' || view === 'trees') { // skip pieces outside the baked area
      const q = z > 13 ? z - 13 : 0, bx = (x * f + tx) >> q, by = (y * f + ty) >> q, t = Z.tiles;
      if (bx < t.x0 || bx > t.x1 || by < t.y0 || by > t.y1) continue;
    }
    jobs.push(analyse(Math.max(z, 13), x * f + tx, y * f + ty).then(a => {
      for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
        const px = tx * size + i, py = ty * size + j;
        paint(a, (j * f + (f >> 1)) * 256 + i * f + (f >> 1), px, py, img.data, (py * 256 + px) * 4);
      }
    }));
  }
  await Promise.all(jobs);
  g.putImageData(img, 0, 0);
  if (view === 'hazard' || view === 'trees') { // this forecast only covers its own zone
    g.globalCompositeOperation = 'destination-in'; g.beginPath();
    Z.ring.forEach(([lon, lat], i) => g[i ? 'lineTo' : 'moveTo']((A.lon2x(lon, z) - x) * 256, (A.lat2y(lat, z) - y) * 256));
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
const stripes = `repeating-linear-gradient(135deg,${css(A.BELOW.color)} 0 3px,${css(A.LEVELS[0].color)} 3px 8px)`;
const key = (bg, name, hint) => `<li><i style="background:${bg}"></i><span>${esc(name)}${hint ? `<small>${esc(hint)}</small>` : ''}</span></li>`;
function legend() {
  const L = A.LEVELS.map(l => key(css(l.color), l.name, l.hint));
  $('legend').innerHTML = view === 'hazard' ? [L[0], key(stripes, A.BELOW.name, A.BELOW.hint), ...L.slice(1)].join('')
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
    $('fc').hidden = true; document.querySelector('[data-view=hazard]').disabled = true; return;
  }
  $('fc').hidden = false; document.querySelector('[data-view=hazard]').disabled = false;
  const old = fc.expires && Date.parse(fc.expires) < Date.now();
  $('fcstatus').innerHTML = (source === 'saved' ? '<b class="warn">The live NWAC feed didn’t load. This is a saved copy.</b> ' : '') +
    (old ? '<b class="warn">This forecast has expired. Don’t use it for today.</b> ' : '') +
    `${source === 'saved' ? 'Issued' : 'Live from NWAC, issued'} ${esc(time(fc.published))}${fc.expires ? `, good until ${esc(time(fc.expires))}` : ''}`;
  const feet = ['Below 4,000 ft', '4,000–5,500 ft', 'Above 5,500 ft'];
  $('danger').innerHTML = '<tr><th></th><th>Today</th><th>Tomorrow</th></tr>' + [2, 1, 0].map(b => `<tr><th>${feet[b]}</th>${[fc.today[b], fc.tomorrow[b]].map(d => `<td><i class="d${d}">${d || '–'}</i>${A.DANGER[d]}</td>`).join('')}</tr>`).join('');
  $('bottom').textContent = plain(fc.bottomLine);
  $('problems').innerHTML = (fc.problems.length > 1 ? '<button data-p="null">All problems together</button>' : '') + fc.problems.map((p, i) =>
    `<button data-p="${fc.problems.length > 1 ? i : 'null'}">${rose(p.where)}<span><b>${esc(p.name)}</b><small>${esc(cap(p.likelihood))}, size ${esc(p.size.join('–'))}</small></span></button>`).join('') || '<p>No avalanche problems listed.</p>';
}

// ---------- tap a point ----------
function reveal(tries = 6) { // tilted ground doesn't pan pixel for pixel, so check again after moving
  const r = popup && popup.getElement() && popup.getElement().getBoundingClientRect(); if (!r) return;
  const left = phone.matches ? 8 : 374, right = innerWidth - (phone.matches ? 8 : 60), top = 60;
  const dx = r.left < left ? r.left - left : r.right > right ? r.right - right : 0, dy = r.top < top ? r.top - top : 0;
  if (!tries || Math.abs(dx) + Math.abs(dy) < 2) return;
  map.once('moveend', () => reveal(tries - 1));
  map.panBy([dx, dy], { duration: still.matches ? 0 : 200 });
}
async function inspect(lngLat) {
  const { lng, lat } = lngLat, X = A.lon2x(lng, 14), Y = A.lat2y(lat, 14), x = Math.floor(X), y = Math.floor(Y);
  popup = popup || new maplibregl.Popup({ anchor: 'bottom', maxWidth: '300px', focusAfterOpen: false });
  popup.setLngLat(lngLat).setHTML('Checking…').addTo(map);
  let a; try { a = await analyse(14, x, y); } catch (e) { popup.setHTML('Terrain didn’t load here. Try again.'); return; }
  const n = Math.floor((Y - y) * 256) * 256 + Math.floor((X - x) * 256);
  const slope = a.slope[n], asp = A.aspectOf(a.asp[n]), ft = a.e[n] * 3.28084, band = A.bandOf(ft), tree = a.canopy[n], up = a.up[n];
  const facts = `<dl><dt>Slope</dt><dd>${Math.round(slope)}°</dd><dt>Faces</dt><dd>${slope < 5 ? 'Flat' : cap(A.ASPECTS[asp])}</dd><dt>Elevation</dt><dd>${(Math.round(ft / 10) * 10).toLocaleString()} ft</dd>${a.known ? `<dt>Tree cover</dt><dd>${tree}%</dd>` : ''}</dl>`;
  if (!ctx || !A.inZone(lng, lat)) { popup.setHTML(facts + `<p>${ctx ? 'Outside the Snoqualmie Pass forecast zone, so today’s problems aren’t applied here.' : 'No forecast loaded.'}</p>`); reveal(); return; }
  const v = A.score(slope, asp, band, tree, up, ctx), lv = A.LEVELS[v & 7];
  const hits = fc.problems.filter((p, i) => (pick == null || i === pick) && p.where[band * 8 + asp]);
  const why = [`Danger is <b>${A.DANGER[fc.today[band]]}</b> at this elevation.`];
  if (hits.length) why.push(`<b>${hits.map(p => esc(p.name)).join(' and ')}</b> ${hits.length > 1 ? 'are' : 'is'} listed for this aspect and elevation${slope < A.RULES.gentle ? ', but the slope is probably too gentle to slide itself' : ''}.`);
  else why.push(`${pick == null ? 'No problem is' : 'The selected problem isn’t'} listed for this aspect and elevation.`);
  if (hits.length && slope >= A.RULES.gentle) why.push(tree >= ctx.treeAt[band * 8 + asp] ? 'Dense trees lower the concern a step. They don’t rule out a slide.' : tree >= 25 ? 'The trees here are too open to count on.' : 'Open ground, no help from trees.');
  if (up >= ctx.runout) why.push('<b>Steep slopes above could run onto this spot.</b>');
  popup.setHTML(`<h3><i style="background:${v & 8 ? stripes : css(lv.color)}"></i>${v & 8 ? (v & 7 ? `${lv.name}, below steep slopes` : A.BELOW.name) : lv.name}</h3>${facts}<p>${why.join(' ')}</p>`); reveal();
}

// ---------- map ----------
function startMap() {
  map = new maplibregl.Map({
    container: 'map', center: [-121.425, 47.437], zoom: 12.6, pitch: 55, bearing: -20, minZoom: 10.5, maxZoom: 16.5, maxPitch: 75,
    maxBounds: [[-122.1, 46.95], [-120.8, 47.8]], attributionControl: { compact: true },
    style: {
      version: 8,
      sources: {
        topo: { type: 'raster', tiles: ['https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/{z}/{y}/{x}'], tileSize: 256, maxzoom: 16, attribution: 'Map: USGS The National Map' },
        dem: { type: 'raster-dem', tiles: [DEM], encoding: 'terrarium', tileSize: 256, maxzoom: 14, attribution: 'Elevation: AWS Terrain Tiles, USGS 3DEP' },
        hill: { type: 'raster-dem', tiles: [DEM], encoding: 'terrarium', tileSize: 256, maxzoom: 14 },
        shade: { type: 'raster', tiles: shadeUrl(), tileSize: 256, minzoom: 11, maxzoom: 14, attribution: 'Tree cover: Meta and World Resources Institute, CC BY 4.0 · Forecast: NWAC' },
        zone: { type: 'geojson', data: { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [Z.ring] } } }
      },
      layers: [
        { id: 'bg', type: 'background', paint: { 'background-color': '#dfe4e0' } },
        { id: 'topo', type: 'raster', source: 'topo', paint: { 'raster-saturation': -0.55 } },
        { id: 'hill', type: 'hillshade', source: 'hill', paint: { 'hillshade-exaggeration': 0.5, 'hillshade-shadow-color': '#1b2a36' } },
        { id: 'shade', type: 'raster', source: 'shade', paint: { 'raster-opacity': 0.6, 'raster-fade-duration': 0 } },
        { id: 'zone', type: 'line', source: 'zone', paint: { 'line-color': '#12324a', 'line-width': 2.5, 'line-dasharray': [3, 2] } }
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
  map.on('click', e => inspect(e.lngLat));
  let failed = false;
  map.on('error', e => { console.warn(e.error || e); if (!failed) { failed = true; $('maperr').hidden = false; } });
}

$('views').addEventListener('click', e => { const b = e.target.closest('button'); if (b && !b.disabled) { view = b.dataset.view; repaint(); } });
$('problems').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; pick = b.dataset.p === 'null' ? null : +b.dataset.p; ctx = A.context(fc, pick); view = 'hazard'; repaint(); });
$('strength').addEventListener('input', e => map && map.setPaintProperty('shade', 'raster-opacity', e.target.value / 100));
$('tilt').addEventListener('click', () => { const flat = map.getPitch() > 5; map.easeTo({ pitch: flat ? 0 : 55, bearing: flat ? 0 : -20 }); });
$('places').addEventListener('change', e => { if (!e.target.value) return; const [lon, lat] = e.target.value.split(',').map(Number); map.flyTo({ center: [lon, lat], zoom: 13.6 }); e.target.value = ''; });

// ---------- floating panel ----------
// Phone: a sheet with three sizes. "half" leaves a square of map above it. Desktop: a card that folds.
const phone = matchMedia('(max-width:760px)'), panel = $('panel'), still = matchMedia('(prefers-reduced-motion:reduce)');
let size = 'half';
const sizes = () => {
  const h = innerHeight, peek = $('scroll').offsetTop;
  return { peek, half: Math.max(peek + 90, Math.min(h * .58, Math.max(h * .4, h - innerWidth))), tall: h - 70 };
};
// Keep the map's working center in the part you can see.
const pad = () => phone.matches ? { top: 0, right: 0, left: 0, bottom: Math.min(sizes()[size], sizes().half) }
  : { top: 0, right: 0, bottom: 0, left: size === 'peek' ? 0 : 364 };
function setSize(s, move = true) {
  size = s; panel.classList.toggle('peek', s === 'peek');
  if (phone.matches) document.documentElement.style.setProperty('--sheet', `${Math.round(sizes()[s])}px`);
  $('fold').textContent = s === 'peek' ? 'Show' : 'Hide'; $('fold').setAttribute('aria-expanded', s !== 'peek');
  if (s === 'peek') $('scroll').scrollTop = 0;
  if (map && move) { map.once('moveend', () => reveal()); map.easeTo({ padding: pad(), duration: still.matches ? 0 : 250 }); }
}
$('fold').addEventListener('click', () => setSize(size === 'peek' ? 'half' : 'peek'));
let drag = null;
const startDrag = e => { if (!phone.matches || e.button) return; drag = { y: e.clientY, h: panel.offsetHeight, moved: false, t: e.timeStamp, last: e.clientY, v: 0 }; e.currentTarget.setPointerCapture(e.pointerId); };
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
  if (document.hidden || Date.now() - loadedAt < 30 * 60e3) return;
  pick = null; await loadForecast(); drawForecast(); repaint();
});

await loadForecast(); drawForecast(); legend();
setSize('half', false);
try { startMap(); } catch (e) { console.error(e); $('map').innerHTML = '<p class="nomap">This map needs WebGL, which isn’t available in this browser.</p>'; }
