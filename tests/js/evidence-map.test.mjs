import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const M = require('../../static/js/evidence-map.js');

test('gap becomes dashed polyline in [lon, lat] order with warn', () => {
  const s = M.toShapes({ action: 'draw_evidence', rid: 'r3', kind: 'gap',
    items: [{ type: 'gap', from: [35.0, 129.1], to: [35.5, 129.2], label: '1 · 60분', warn: true }] });
  assert.deepEqual(s, [{ kind: 'polyline', positions: [[129.1, 35.0], [129.2, 35.5]], label: '1 · 60분', dashed: true, warn: true, rid: 'r3' }]);
});

test('point and line items', () => {
  const s = M.toShapes({ rid: 'r1', items: [
    { type: 'point', at: [35.1, 129.2], label: 'a ↔ b' },
    { type: 'line', points: [[35, 129], [35.2, 129.3]], label: '7' }] });
  assert.deepEqual(s[0], { kind: 'point', positions: [[129.2, 35.1]], label: 'a ↔ b', dashed: false, warn: false, rid: 'r1' });
  assert.deepEqual(s[1].positions, [[129, 35], [129.3, 35.2]]);
  assert.equal(s[1].kind, 'polyline');
  assert.equal(s[1].dashed, false);
});

test('bounds wraps every point; empty is null', () => {
  const s = M.toShapes({ rid: 'r1', items: [{ type: 'point', at: [35.1, 129.2] }, { type: 'gap', from: [34.9, 129.0], to: [35.3, 129.5] }] });
  assert.deepEqual(M.bounds(s), { west: 129.0, south: 34.9, east: 129.5, north: 35.3 });
  assert.deepEqual(M.toShapes({ rid: 'r1', items: [] }), []);
  assert.deepEqual(M.toShapes(null), []);
  assert.equal(M.bounds([]), null);
});
