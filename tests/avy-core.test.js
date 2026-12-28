// node --test tests/*.test.js
const test = require('node:test'), assert = require('node:assert');
const A = require('../avy-core.js');
const all = b => A.ASPECTS.map(a => `${a} ${b}`);
const fc = (problems, danger = { lower: 1, middle: 2, upper: 3 }) => A.normalize({ danger: [{ ...danger, valid_day: 'current' }], forecast_avalanche_problems: problems });
const wind = { rank: 1, name: 'Wind Slab', likelihood: 'likely', size: ['1', '2'], location: [...all('upper'), ...all('middle')] };
const N = 0, S = 4, LOW = 0, MID = 1, UP = 2;

test('live and saved forecasts normalize the same way', () => {
  const s = A.normalize(require('../data/nwac/forecasts/snoqualmie-pass.json'));
  assert.deepEqual(s.today, [1, 2, 3]); assert.deepEqual(s.tomorrow, [1, 2, 2]);
  assert.deepEqual(s.problems[0].where, fc([wind]).problems[0].where);
  assert.equal(s.problems[0].where.filter(Boolean).length, 16);
});
test('steeper and higher danger mean more concern', () => {
  const c = A.context(fc([wind]), null), v = (sl, b) => A.score(sl, N, b, 0, 0, c);
  assert.deepEqual([20, 27, 32, 38].map(s => v(s, UP)), [0, 2, 3, 4]);
  assert.deepEqual([20, 27, 32, 38].map(s => v(s, MID)), [0, 1, 2, 3]);
  assert.deepEqual([20, 27, 32, 38].map(s => v(s, LOW)), [0, 0, 1, 1]);
});
test('dense trees lower a step but never make a steep slope green', () => {
  const c = A.context(fc([wind]), null);
  assert.equal(A.score(38, N, MID, 80, 0, c), 2); assert.equal(A.score(38, N, MID, 40, 0, c), 3);
  assert.equal(A.score(31, N, MID, 100, 0, c), 1);
  const p = A.context(fc([wind, { ...wind, rank: 2, name: 'Persistent Slab' }]), null);
  assert.equal(A.score(38, N, MID, 60, 0, p), 3, '60% cover does not count for a persistent slab');
});
test('aspect matters when the rose is partial', () => {
  const c = A.context(fc([{ ...wind, location: ['north upper'] }]), null);
  assert.equal(A.score(38, N, UP, 0, 0, c), 4); assert.equal(A.score(38, S, UP, 0, 0, c), 2);
});
test('gentle ground below steep slopes is flagged, farther out on big days', () => {
  assert.equal(A.score(10, N, LOW, 0, 26, A.context(fc([wind]), null)), 8);
  assert.equal(A.score(10, N, LOW, 0, 22, A.context(fc([wind]), null)), 0);
  assert.equal(A.score(10, N, LOW, 0, 22, A.context(fc([{ ...wind, size: ['2', '3'] }]), null)), 8);
  assert.equal(A.score(10, N, LOW, 0, 22, A.context(fc([wind], { lower: 2, middle: 3, upper: 4 }), 0)), 8);
});
test('band edges, aspect sectors and zone', () => {
  assert.deepEqual([2000, 3999, 4000, 5499, 5500, 7000].map(A.bandOf), [0, 0, 1, 1, 2, 2]);
  assert.deepEqual([0, 22, 23, 180, 359, 337].map(A.aspectOf), [0, 0, 1, 4, 0, 7]);
  assert.ok(A.inZone(-121.4138, 47.4235)); assert.ok(!A.inZone(-121.089, 47.7448));
});
