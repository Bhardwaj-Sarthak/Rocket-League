import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  GRID_WIDTH, PlayerHeatCache, collectPlayerHeat, colorizeHeat,
} from '../web/heatmap.mjs';

const cell = 50 * GRID_WIDTH + 50;
const total = (buffer) => buffer.reduce((sum, value) => sum + value, 0);

function matrix(overrides = {}) {
  return collectPlayerHeat({
    samples: [
      [0, 0, 200, 0, 600, 10, true],
      [0, 0, 15, 0, 1200, 60, false],
      [0, 0, 300, 0, 2200, 80, true],
      [0, 0, 30, 0, 0, 100, false],
    ],
    times: [0, 0.1, 0.2, 0.8],
    phases: ['active', 'kickoff', 'active', 'active'],
    zoneIds: ['D-M', 'D-M', 'A-M', 'A-M'],
    zones: new Set(),
    layer: 'density',
    activeOnly: true,
    start: 0.05,
    end: 0.8,
    first: 0,
    last: 3,
    maxSeconds: 0.25,
    project: () => [50, 50],
    ...overrides,
  });
}

test('player matrices preserve timestamp weighting and sample filters', () => {
  const all = matrix();
  assert.equal(all.count, 2);
  assert.equal(all.occupancy[cell], 0.30);
  assert.equal(all.speedIntegral[cell], 580);
  assert.equal(matrix({ activeOnly: false }).occupancy[cell], 0.4);
  assert.equal(matrix({ zones: new Set(['D-M']) }).occupancy[cell], 0.05);
  assert.equal(matrix({ layer: 'aerial', activeOnly: false }).occupancy[cell], 0.30);
  assert.equal(matrix({ layer: 'boost', activeOnly: false }).occupancy[cell], 0.30);
});

test('the cache isolates players and retains raw matrices across style changes', () => {
  const cache = new PlayerHeatCache();
  const a = cache.get(0, 'range', matrix);
  const b = cache.get(1, 'range', () => matrix({ project: () => [52, 50] }));
  assert.notEqual(a.occupancy, b.occupancy);
  assert.equal(b.occupancy[cell], 0);
  assert.equal(cache.get(0, 'range', () => assert.fail('cached matrix was regenerated')), a);
  const smoothed = cache.smooth(a, 4);
  assert.equal(cache.smooth(a, 4), smoothed);
  assert.equal(cache.smooth(a, 0), a);
  assert.ok(smoothed.occupancy[cell] < a.occupancy[cell]);
  assert.ok(Math.abs(total(smoothed.occupancy) - total(a.occupancy)) < 1e-12);
  assert.ok(Math.abs(total(smoothed.speedIntegral) - total(a.speedIntegral)) < 1e-9);
  cache.clear();
  assert.notEqual(cache.get(0, 'range', matrix), a);
});

test('individual rendering retains identity and shared scale compares physical occupancy', () => {
  const short = matrix({ zones: new Set(['D-M']) });
  const long = matrix();
  const blue = { matrix: short, color: [105, 181, 255], opacity: 1 };
  const orange = { matrix: long, color: [255, 161, 83], opacity: 1 };
  const raster = (fields, normalization) => colorizeHeat(fields, { layer: 'density', normalization });
  const alpha = (pixels) => pixels[cell * 4 + 3];
  const blueRelative = raster([blue], 'relative');
  const orangeRelative = raster([orange], 'relative');
  assert.equal(alpha(blueRelative), alpha(orangeRelative));
  assert.ok(alpha(raster([blue], 'absolute')) < alpha(raster([orange], 'absolute')));
  assert.ok(blueRelative[cell * 4 + 2] > blueRelative[cell * 4]);
  assert.ok(orangeRelative[cell * 4] > orangeRelative[cell * 4 + 2]);
  assert.equal(alpha(raster([{ ...blue, opacity: 0 }], 'relative')), 0);
  raster([blue, orange], 'relative');
  assert.deepEqual(raster([blue], 'relative'), blueRelative);
});
