import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const R = require('../../static/js/search-replay.js');

const line = (n, lat0) => Array.from({ length: n }, (_, i) => [lat0 + i * 0.001, 129.0]);
const trace = (n, found) => ({ t0: '2026-12-10T01:05:00Z', dt: 10, found_step: found,
  drones: [line(n, 35.0), line(n, 35.1), line(n, 35.2)], target: line(n, 34.9) });

test('frame grows drone tracks with k', () => {
  const kinds = (f) => f.items.map((i) => i.type);
  const f0 = R.frameAt(trace(121, null), 0);
  assert.equal(f0.action, 'draw_evidence');
  assert.equal(f0.rid, 'replay');
  assert.ok(!kinds(f0).includes('line'));
  const f5 = R.frameAt(trace(121, null), 5);
  const lines = f5.items.filter((i) => i.type === 'line');
  assert.equal(lines.length, 3);
  assert.equal(lines[0].points.length, 6);
  const tgt = f5.items.find((i) => i.type === 'gap');
  assert.deepEqual([tgt.from, tgt.to], [[34.9, 129.0], [34.9 + 120 * 0.001, 129.0]]);
  assert.equal(f5.items.find((i) => i.type === 'point' && i.label).label, '표적(직선 근사)');
});

test('target label gives way to the found marker (no overlapping labels)', () => {
  const labels = R.frameAt(trace(31, 30), 30).items.filter((i) => i.label).map((i) => i.label);
  assert.deepEqual(labels, ['5.0분에 발견']);
});

test('found marker appears only from the found step', () => {
  const t = trace(31, 30);
  assert.ok(!R.frameAt(t, 29).items.some((i) => i.warn));
  const m = R.frameAt(t, 30).items.find((i) => i.warn);
  assert.equal(m.label, '5.0분에 발견');
  assert.deepEqual(m.at, t.target[30]);
  assert.deepEqual(R.frameAt(t, 99).items.find((i) => i.warn).at, t.target[30]);   // 기록 끝을 넘어도 마지막 자리
});

test('not found → note at the end only', () => {
  assert.equal(R.endNote(trace(121, null), 120), '20분 안에 못 찾음');
  assert.equal(R.endNote(trace(121, null), 60), null);
  assert.equal(R.endNote(trace(31, 30), 120), null);
});
