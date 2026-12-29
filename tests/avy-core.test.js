// node --test tests/*.test.js
const test = require('node:test'), assert = require('node:assert');
const A = require('../avy-core.js');
const all = b => A.ASPECTS.map(a => `${a} ${b}`);
const fc = (problems, danger = { lower: 1, middle: 2, upper: 3 }) => A.normalize({ danger: [{ ...danger, valid_day: 'current' }], forecast_avalanche_problems: problems });
const wind = { rank: 1, name: 'Wind Slab', likelihood: 'likely', size: ['1', '2'], location: [...all('upper'), ...all('middle')] };
const ZONES = require('../data/nwac/zones.json'), zone = s => ZONES.find(z => z.slug === s);
const NO = 0, S = 4, LOW = 0, MID = 1, UP = 2;

test('live and saved forecasts normalize the same way', () => {
  const s = A.normalize(require('../data/nwac/forecasts/snoqualmie-pass.json'));
  assert.deepEqual(s.today, [1, 2, 3]); assert.deepEqual(s.tomorrow, [1, 2, 2]);
  assert.deepEqual(s.problems[0].where, fc([wind]).problems[0].where);
  assert.equal(s.problems[0].where.filter(Boolean).length, 16);
});
test('steeper and higher danger mean more concern', () => {
  const c = A.context(fc([wind]), null), v = (sl, b) => A.score(sl, NO, b, 0, c);
  assert.deepEqual([20, 27, 32, 38].map(s => v(s, UP)), [0, 2, 3, 4]);
  assert.deepEqual([20, 27, 32, 38].map(s => v(s, MID)), [0, 1, 2, 3]);
  assert.deepEqual([20, 27, 32, 38].map(s => v(s, LOW)), [0, 0, 1, 1]);
});
test('dense trees lower a step but never make a steep slope green', () => {
  const c = A.context(fc([wind]), null);
  assert.equal(A.score(38, NO, MID, 80, c), 2); assert.equal(A.score(38, NO, MID, 40, c), 3);
  assert.equal(A.score(31, NO, MID, 100, c), 1);
  const p = A.context(fc([wind, { ...wind, rank: 2, name: 'Persistent Slab' }]), null);
  assert.equal(A.score(38, NO, MID, 60, p), 3, '60% cover does not count for a persistent slab');
});
test('aspect matters when the rose is partial', () => {
  const c = A.context(fc([{ ...wind, location: ['north upper'] }]), null);
  assert.equal(A.score(38, NO, UP, 0, c), 4); assert.equal(A.score(38, S, UP, 0, c), 2);
});
// A 400 m high, 38 degree, west-facing wall (rising to the east) above a flat basin.
const N = 160, RES = 13, wall = lake => { const e = new Float32Array(N * N); for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) e[y * N + x] = 1700 + Math.min(400, Math.max(0, (x - 90) * RES * 0.78)) + (lake ? 0 : Math.max(0, 90 - x) * -0.2); return e; };
const Zn = { middleFt: 5000, upperFt: 6000 };
const grades = (problems, danger, winds, lake) => { // meters from the foot of the wall where each grade ends
  const c = A.context(fc(problems, danger), null, winds), o = A.overhead(wall(lake), new Uint8Array(N * N), N, RES, 0, Zn, c.paths), row = 80 * N;
  return [3, 2, 1].map(g => { let far = 0; for (let x = 1; x <= 90; x++) if (o[row + x] >> 5 >= g) far = Math.max(far, (90 - x) * RES); return far; });
};
const everywhere = [...all('upper'), ...all('middle'), ...all('lower')];
const slab = o => ({ ...wind, location: everywhere, ...o });
test('slide paths fade with distance and reach farther for bigger avalanches', () => {
  const [a3, a2, a1] = grades([slab()]), [b3, b2, b1] = grades([slab({ size: ['2', '3'] })]), h = grades([slab()], { lower: 3, middle: 4, upper: 4 });
  assert.ok(a3 > 0 && a3 < a2 && a2 < a1, `${[a3, a2, a1]}`);
  assert.ok(b1 > a1 && b2 > a2, 'size 3 runs farther'); assert.deepEqual(h, [b3, b2, b1], 'High danger moves down one row');
  // on the flat a slide runs about head / tan(angle)
  for (const [got, head, deg] of [[a1, 60, 26], [b1, 160, 22]]) { const want = head / Math.tan(deg * Math.PI / 180); assert.ok(Math.abs(got - want) < 40, `${got} vs ${want}`); }
});
test('slides cross a flat lake', () => assert.ok(grades([slab()], undefined, null, true)[2] > 80));
test('only slopes on the danger rose send slides down', () => {
  assert.deepEqual(grades([slab({ location: ['east upper', 'east middle', 'east lower'] })]), [0, 0, 0]);
  assert.ok(grades([slab({ location: ['west upper', 'west middle', 'west lower'] })])[2] > 0);
});
test('less likely problems and slopes the wind is not loading are marked one grade fainter, not shorter', () => {
  const full = grades([slab()]), poss = grades([slab({ likelihood: 'possible' })]);
  assert.equal(poss[0], 0); assert.deepEqual(poss.slice(1), full.slice(1));
  assert.deepEqual(grades([slab()], undefined, ['E']), full, 'east wind loads this west-facing wall');
  assert.deepEqual(grades([slab()], undefined, ['W']), poss); assert.deepEqual(grades([slab({ name: 'Storm Slab' })], undefined, ['W']), full);
});
test('band edges, aspect sectors and zone', () => {
  assert.deepEqual([2000, 3999, 4000, 5499, 5500, 7000].map(f => A.bandOf(f, zone('snoqualmie-pass'))), [0, 0, 1, 1, 2, 2]);
  assert.deepEqual([4999, 5000, 5999, 6000].map(f => A.bandOf(f, zone('stevens-pass'))), [0, 1, 1, 2]);
  assert.deepEqual([0, 22, 23, 180, 359, 337].map(A.aspectOf), [0, 0, 1, 4, 0, 7]);
  const q = zone('snoqualmie-pass'); assert.ok(A.inZone(-121.4138, 47.4235, q)); assert.ok(!A.inZone(-121.089, 47.7448, q));
});
test('band edges parse from NWAC wording, and bad wording is refused', () => {
  assert.deepEqual(A.bandEdges({ lower: 'Lower Elevations <br>5000-3000ft', middle: 'Middle Elevations <br>6000-5000ft', upper: 'Upper <br> 7000-6000ft' }), { middleFt: 5000, upperFt: 6000 });
  assert.equal(A.bandEdges({ lower: 'Below treeline' }), null); assert.equal(A.bandEdges(null), null);
});
test('every zone has a saved forecast, sane bands and baked terrain', () => {
  assert.equal(ZONES.length, 10);
  const idx = require('../data/terrain/index.json');
  for (const z of ZONES) {
    const f = A.normalize(require(`../data/nwac/forecasts/${z.slug}.json`));
    assert.ok(f.today.some(Boolean) && f.problems.every(p => p.where.some(Boolean)), z.slug);
    assert.ok(z.middleFt >= 4000 && z.upperFt > z.middleFt && z.ring.length > 10);
    for (const [lon, lat] of z.ring) { const x = Math.floor(A.lon2x(lon, 13)), y = Math.floor(A.lat2y(lat, 13)); assert.ok((idx[x] || []).some(([a, b]) => y >= a && y <= b), `${z.slug} ${x}/${y}`); }
  }
});
test('tour facts match aspects and elevation, and say when data is missing', () => {
  const z = zone('snoqualmie-pass'), f = fc([{ ...wind, location: ['north middle', 'north upper', 'west upper'] }]), T = (aspects, bottom, top) => A.tourFacts({ aspects, elevation_ft: { bottom, top } }, f, z);
  assert.deepEqual(T(['N', 'W'], 4100, 5000), ['Danger up to Moderate (4,000–5,500 ft)', 'Wind Slab (likely, size 1–2) is listed on its N slopes, 4,000–5,500 ft']);
  assert.match(T(['W'], 5000, 6000)[1], /W slopes, above 5,500 ft$/); assert.match(T(['S'], 3000, 6000)[1], /^No listed problem/);
  assert.match(T([], 3000, 4500)[1], /Aspects not known/); assert.match(T(['N'], null, null)[0], /Elevation not known/);
});
test('tour library uses the same bands as NWAC and every tour has a map point in its zone', () => {
  const lib = require('../data/tours/tours.json'), geo = JSON.parse(require('fs').readFileSync(__dirname + '/../data/tours/tours.geojson'));
  for (const s of ['stevens-pass', 'snoqualmie-pass']) assert.deepEqual([lib.nwac_bands_ft[s].lower_below, lib.nwac_bands_ft[s].upper_above], [zone(s).middleFt, zone(s).upperFt]);
  for (const t of lib.tours) { const g = geo.features.find(x => x.properties.id === t.id); assert.ok(g && A.inZone(...g.geometry.coordinates, zone(t.zone)), t.id); }
});
test('the map sorts tours exactly like scripts/sort_tours.py', () => {
  const fs = require('fs'), os = require('os'), path = require('path'), { execFileSync } = require('child_process'), root = path.join(__dirname, '..');
  const lib = require('../data/tours/tours.json'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sort-')), slugs = ['stevens-pass', 'snoqualmie-pass'];
  for (const [winds, reactive] of [[['E', 'SW'], ['S', 'SE', 'SW']], [['S', 'SE', 'E'], []], [A.COMPASS, []]]) {
    const out = path.join(dir, 'o.json'), args = slugs.flatMap(z => ['--wind', `${z}=${winds}`, ...(reactive.length ? ['--reactive', `${z}=${reactive}`] : [])]);
    execFileSync('python3', [path.join(root, 'scripts/sort_tours.py'), ...args, '--json', out]);
    for (const r of JSON.parse(fs.readFileSync(out)).results) {
      const f = A.normalize(JSON.parse(fs.readFileSync(path.join(root, `data/nwac/forecasts/${r.zone}.json`))));
      const { group, factors, manage, worry } = r; assert.deepEqual(A.classify(lib.tours.find(t => t.id === r.id), f, zone(r.zone), winds, reactive), { group, factors, manage, worry }, r.id);
    }
  }
  fs.rmSync(dir, { recursive: true });
});
