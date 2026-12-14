import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const RD = require('../../static/js/risk-display.js');

const ship = (mmsi, lat = 34, lng = 129) => ({ mmsi, name: 'S' + mmsi, lat, lng });
const ml = (a, b, level, dcpa = 0.2) => ({ ship_a: ship(a), ship_b: ship(b), risk_level: level, dcpa_nm: dcpa });
const cpa = (a, b, severity, dcpa = 0.2) => ({ ship_a: ship(a), ship_b: ship(b), severity, dcpa_nm: dcpa });

test('select maps ml risk_level 3/2/1 to danger/warning/caution and drops 0', () => {
  const d = RD.select({ ml: { available: true, risks: [ml(1, 2, 3), ml(3, 4, 2), ml(5, 6, 1), ml(7, 8, 0)] } });
  assert.equal(d.aiOff, false);
  assert.equal(d.source, 'ml');
  assert.deepEqual(d.pairs.map(p => p.tier), ['danger', 'warning', 'caution']);
});

test('select falls back to CPA danger when ml unavailable', () => {
  const d = RD.select({
    ml: { available: false, risks: [ml(1, 2, 3)] },
    // CPA 백엔드: 'caution' = 중간, 'warning' = 최저 — 둘 다 대체 표시에서 제외
    distance: { risks: [cpa(10, 11, 'danger'), cpa(12, 13, 'caution'), cpa(14, 15, 'warning')] },
  });
  assert.equal(d.aiOff, true);
  assert.equal(d.source, 'cpa');
  assert.deepEqual(d.pairs.map(p => p.tier), ['danger']);
  assert.equal(d.pairs[0].a.mmsi, 10);
});

test('missing available flag is treated as available', () => {
  const d = RD.select({ ml: { risks: [ml(1, 2, 3)] } });
  assert.equal(d.aiOff, false);
  assert.equal(d.source, 'ml');
  assert.equal(d.pairs.length, 1);
});

test('select on empty data returns no pairs', () => {
  assert.deepEqual(RD.select({}), { aiOff: false, source: 'ml', pairs: [] });
});

test('pairs carry ship coordinates', () => {
  const d = RD.select({ ml: { risks: [{ ship_a: ship(1, 22.3, 114.1), ship_b: ship(2, 22.4, 114.2), risk_level: 3, dcpa_nm: 0.1 }] } });
  const p = d.pairs[0];
  assert.deepEqual([p.a.lat, p.a.lng, p.b.lat, p.b.lng], [22.3, 114.1, 22.4, 114.2]);
  assert.equal(p.dcpa, 0.1);
});

test('alertCount counts danger and warning only', () => {
  const d = RD.select({ ml: { risks: [ml(1, 2, 3), ml(3, 4, 2), ml(5, 6, 1), ml(7, 8, 1)] } });
  assert.equal(RD.alertCount(d), 2);
});

test('shipTiers keeps the worst tier per ship', () => {
  const d = RD.select({ ml: { risks: [ml(1, 2, 1), ml(1, 3, 3)] } });
  const t = RD.shipTiers(d.pairs);
  assert.equal(t['1'], 'danger');
  assert.equal(t['2'], 'caution');
  assert.equal(t['3'], 'danger');
});

test('oneLinePerShip gives a hub ship a single line', () => {
  const d = RD.select({ ml: { risks: [ml(9, 1, 1), ml(9, 2, 3), ml(9, 3, 2)] } });
  const lines = RD.oneLinePerShip(d.pairs);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].tier, 'danger');
  assert.equal(lines[0].b.mmsi, 2);
});

test('oneLinePerShip breaks tier ties by smaller dcpa', () => {
  const d = RD.select({ ml: { risks: [ml(9, 1, 3, 0.5), ml(9, 2, 3, 0.1)] } });
  const lines = RD.oneLinePerShip(d.pairs);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].b.mmsi, 2);
});

test('oneLinePerShip does not reorder its input', () => {
  const d = RD.select({ ml: { risks: [ml(1, 2, 1), ml(3, 4, 3)] } });
  const before = d.pairs.map(p => p.tier);
  RD.oneLinePerShip(d.pairs);
  assert.deepEqual(d.pairs.map(p => p.tier), before);
});
