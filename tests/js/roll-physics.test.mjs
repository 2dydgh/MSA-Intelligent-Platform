import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const RP = require('../../static/js/roll-physics.js');

test('encounterPeriod head seas shortens period', () => {
  const te = RP.encounterPeriod(8, 10, 180);     // 마주 오는 파도
  assert.ok(te > 0 && te < 8, String(te));
});

test('encounterPeriod returns Infinity when riding the wave', () => {
  // 뒤따르는 파(0°)에서 배 속도가 파 위상속도(gT/2π ≈ 12.49 m/s ≈ 24.28 kt)와 같으면 발산
  assert.equal(RP.encounterPeriod(8, 9.81 * 8 / (2 * Math.PI) / 0.5144, 0), Infinity);
});

test('encounterPeriod returns 0 without wave period', () => {
  assert.equal(RP.encounterPeriod(0, 10, 90), 0);
  assert.equal(RP.encounterPeriod(null, 10, 90), 0);
});

test('resonanceMultiplier boundaries', () => {
  assert.equal(RP.resonanceMultiplier(10, 10.99), 3.5);
  assert.equal(RP.resonanceMultiplier(10, 11.0), 1.8);
  assert.equal(RP.resonanceMultiplier(10, 12.49), 1.8);
  assert.equal(RP.resonanceMultiplier(10, 12.5), 1.0);
});

test('resonanceMultiplier ignores Infinity and 0', () => {
  for (const te of [Infinity, 0, NaN, -3]) assert.equal(RP.resonanceMultiplier(10, te), 1.0);
  assert.equal(RP.resonanceMultiplier(null, 10), 1.0);
});

test('clampRoll caps at ±35', () => {
  assert.equal(RP.MAX_ROLL_DEG, 35);
  assert.equal(RP.clampRoll(40), 35);
  assert.equal(RP.clampRoll(-50), -35);
  assert.equal(RP.clampRoll(12.5), 12.5);
});

test('shipDims uses valid AIS dims', () => {
  assert.deepEqual(RP.shipDims({ length: 225, beam: 32 }, 'cargo'), { lengthM: 225, beamM: 32 });
});

test('shipDims falls back on bad AIS dims', () => {
  for (const ship of [{ length: 0, beam: 0 }, { length: 1, beam: 10 }, { length: null }, { length: 40, beam: 60 }, {}]) {
    assert.deepEqual(RP.shipDims(ship, 'fishing'), { lengthM: 24, beamM: 7 }, JSON.stringify(ship));
  }
  assert.deepEqual(RP.shipDims({}, 'unknown-type'), { lengthM: 60, beamM: 12 });   // other
});

test('sceneScale is length over 30', () => {
  assert.equal(RP.sceneScale(30), 1);
  assert.equal(RP.sceneScale(225), 7.5);
});

test('scaleWaves shrinks waves for long ships and keeps steepness', () => {
  const waves = [{ k: 0.0628, A: 1.5, omega: 0.785, Q: 0.9, dirX: 1, dirY: 0 }];
  const s = RP.scaleWaves(waves, 7.5);                 // 225 m 배 → 정규화 길이 30 에 맞춰 파도를 1/7.5 로
  assert.ok(Math.abs(s[0].k - 0.0628 * 7.5) < 1e-9);
  assert.ok(Math.abs(s[0].A - 1.5 / 7.5) < 1e-9);
  assert.equal(s[0].omega, 0.785);                     // 시간은 그대로
  assert.ok(Math.abs(s[0].Q * s[0].k * s[0].A - 0.9 * 0.0628 * 1.5) < 1e-9);
  assert.equal(waves[0].k, 0.0628);                    // 입력은 건드리지 않는다
});

test('foamAmount is zero on gentle seas', () => {
  assert.equal(RP.foamAmount(0.5, 100), 0);
});

test('foamAmount saturates on steep seas', () => {
  assert.equal(RP.foamAmount(8, 80), 1);
});

test('foamAmount is monotonic in height', () => {
  let prev = -1;
  for (let h = 0; h <= 10; h += 0.5) {
    const f = RP.foamAmount(h, 100);
    assert.ok(f >= prev && f >= 0 && f <= 1, `h=${h} f=${f}`);
    prev = f;
  }
  assert.equal(RP.foamAmount(3, 0), 0);   // 파장 정보 없음 → 0
});

const RR = require('../../static/js/roll-risk.js');

test('resonanceMultiplier follows RollRisk thresholds', () => {
  const keep = { ...RR.THRESHOLDS };
  try {
    RR.THRESHOLDS.resoDangerS = 0.5; RR.THRESHOLDS.resoCautionS = 1.5;   // 전문가 검토로 기준이 바뀌면
    assert.equal(RP.resonanceMultiplier(10, 10.7), 1.8);                  // 물리도 같이 따라간다
    assert.equal(RP.resonanceMultiplier(10, 11.6), 1.0);
  } finally { Object.assign(RR.THRESHOLDS, keep); }
});

test('naturalRollPeriod uses AIS beam only when AIS dims are valid', () => {
  assert.ok(Math.abs(RP.naturalRollPeriod({ length: 152, beam: 28 }, 8.3) - 20.1) < 0.1);
  for (const ship of [{ length: 40, beam: 60 }, { length: 30, beam: 1 }, { length: 0, beam: 10 }, {}]) {
    assert.equal(RP.naturalRollPeriod(ship, 8.3), 8.3, JSON.stringify(ship));   // 선종 대표 주기
  }
});

test('gradeCoord keeps ends and packs vertices near the ship', () => {
  assert.equal(RP.gradeCoord(0, 1000), 0);
  assert.equal(RP.gradeCoord(1000, 1000), 1000);
  assert.equal(RP.gradeCoord(-1000, 1000), -1000);
  let prev = -Infinity;
  for (let u = -1000; u <= 1000; u += 10) { const x = RP.gradeCoord(u, 1000); assert.ok(x > prev); prev = x; }
  assert.ok(RP.gradeCoord(10, 1000) <= 1.5);            // 200칸 격자에서 배 둘레 간격 ≤ 1.5 단위(원래 10)
  assert.ok(RP.gradeCoord(300, 1000) >= 50);            // 바깥은 여전히 덮는다
});

// 한국 연안 기상 격자(/api/v1/weather/korea-grid)에서 배에 가장 가까운 '바다' 칸 — 세계 15° 격자는 부산에서 육지 점을 잡아 파고 0 이었다
const CELLS = [
  { lat: 35.0, lng: 129.0, wave_height: 0, wave_period: 0, wave_direction: 0 },      // 해양 자료 없음(육지 칸)
  { lat: 34.95, lng: 129.1, wave_height: 3.38, wave_period: 7.55, wave_direction: 44 },
  { lat: 35.21, lng: 129.25, wave_height: 2.98, wave_period: 7.5, wave_direction: 49 },
];

test('nearestSeaCell picks the closest cell that has marine data', () => {
  assert.equal(RP.nearestSeaCell(CELLS, 35.03, 129.01).wave_direction, 44);
});

test('nearestSeaCell is null outside the grid or without cells', () => {
  assert.equal(RP.nearestSeaCell(CELLS, 1.2, 103.9), null);   // 싱가포르
  assert.equal(RP.nearestSeaCell(null, 35.03, 129.01), null);
});
