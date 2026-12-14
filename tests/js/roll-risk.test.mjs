import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const RR = require('../../static/js/roll-risk.js');

// 일정 간격(0.5초)으로 표본을 채운다. f(t) = 그 시각의 횡요각
function fill(win, fromS, toS, f) {
  for (let t = fromS; t <= toS + 1e-9; t += 0.5) RR.push(win, t, f(t));
  return win;
}
const sine = (amp, periodS = 10) => t => amp * Math.sin(2 * Math.PI * t / periodS);

test('empty window is settling and safe', () => {
  const r = RR.judge({ win: RR.createWindow() });
  assert.equal(r.level, 'safe');
  assert.equal(r.settling, true);
  assert.deepEqual(r.reasons, []);
});

test('resonance danger is immediate', () => {
  const r = RR.judge({ win: RR.createWindow(), naturalT: 12, encounterT: 12.6 });
  assert.equal(r.level, 'danger');
  assert.equal(r.settling, true);
  assert.equal(r.reasons[0], '공진 위험 — 조우주기와 고유주기 차 0.6초');
});

test('max 25 over 20s is danger (boundary inclusive)', () => {
  const win = fill(RR.createWindow(), 0, 20, t => (t === 10 ? 25 : 3));
  const r = RR.judge({ win });
  assert.equal(r.level, 'danger');
  assert.equal(r.settling, false);
  assert.ok(r.reasons.includes('최근 20초 최대 25.0°'));
});

test('max 15 is caution, 14.9 is safe', () => {
  assert.equal(RR.judge({ win: fill(RR.createWindow(), 0, 20, t => (t === 10 ? -15 : 1)) }).level, 'caution');
  assert.equal(RR.judge({ win: fill(RR.createWindow(), 0, 20, t => (t === 10 ? 14.9 : 1)) }).level, 'safe');
});

test('rms 6 is caution', () => {
  const r = RR.judge({ win: fill(RR.createWindow(), 0, 20, sine(8.6)) });   // 0.5초 간격 표본 → RMS ≈ 6.0, 최대 < 15
  assert.equal(r.level, 'caution');
  assert.ok(r.reasons.some(s => /^최근 20초 RMS 6\.0°$/.test(s)), r.reasons.join(' | '));
});

test('window drops samples older than 90s', () => {
  const win = fill(RR.createWindow(), 0, 120, sine(2));
  assert.equal(RR.stats(win).spanS, 90);
});

test('reset clears samples and settles again', () => {
  const win = fill(RR.createWindow(), 0, 30, () => 30);
  assert.equal(RR.judge({ win }).level, 'danger');
  RR.reset(win);
  const r = RR.judge({ win });
  assert.equal(r.settling, true);
  assert.equal(r.level, 'safe');
});

test('judge ignores non-finite encounter', () => {
  for (const encounterT of [Infinity, 0, NaN]) {
    const r = RR.judge({ win: RR.createWindow(), naturalT: 10, encounterT });
    assert.equal(r.level, 'safe');
    assert.ok(!r.reasons.join(' ').match(/Infinity|NaN/));
  }
});

test('judge without naturalT/encounterT uses roll stats only', () => {
  const r = RR.judge({ win: fill(RR.createWindow(), 0, 20, t => (t === 5 ? 18 : 2)) });
  assert.equal(r.level, 'caution');
  assert.deepEqual(r.reasons, ['최근 20초 최대 18.0°']);
});

test('higher of resonance and roll levels wins', () => {
  const win = fill(RR.createWindow(), 0, 20, t => (t === 5 ? 26 : 2));
  const r = RR.judge({ win, naturalT: 10, encounterT: 12 });   // 공진 주의(차 2.0) + 최대 26 → 위험
  assert.equal(r.level, 'danger');
  assert.equal(r.reasons.length, 2);
  // 카드는 첫 이유만 보인다 — 단계를 정한 이유(위험)가 먼저, 같은 단계끼리는 공진 → 최대 → RMS
  assert.deepEqual(r.reasons, ['최근 20초 최대 26.0°', '공진 근접 — 조우주기와 고유주기 차 2.0초']);
});

const pts = s => s.split(' ').map(p => p.split(',').map(Number));

test('sparkPoints maps time to x and roll to y', () => {
  const win = RR.createWindow();
  RR.push(win, 0, 0);
  RR.push(win, 90, 35);
  const p = pts(RR.sparkPoints(win, 160, 44));
  assert.deepEqual(p[0], [0, 22]);                  // 90초 전 = 왼쪽 끝, 0° = 가운데
  assert.deepEqual(p[p.length - 1], [160, 0]);      // 지금 = 오른쪽 끝, +35° = 위
});

test('sparkPoints of empty window is empty string', () => {
  assert.equal(RR.sparkPoints(RR.createWindow(), 160, 44), '');
});

test('sparkPoints downsamples to at most width points and clamps y', () => {
  const win = fill(RR.createWindow(), 0, 90, sine(50));   // 181 표본, 진폭이 눈금(35°)을 넘는다
  const p = pts(RR.sparkPoints(win, 40, 44));
  assert.ok(p.length <= 41, String(p.length));
  assert.ok(p.every(([x, y]) => x >= 0 && x <= 40 && y >= 0 && y <= 44));
  assert.equal(p[p.length - 1][0], 40);              // 마지막 표본은 늘 남는다
});

test('describe shows a neutral pending state while settling without reasons', () => {
  const d = RR.describe(RR.judge({ win: RR.createWindow() }), 3.2);
  assert.equal(d.level, 'pending');
  assert.equal(d.pill, '판정 중');
  assert.ok(!/기준 안/.test(d.reason), d.reason);
  assert.ok(/잠정 기준\(주의 15° \/ 위험 25°\)/.test(d.sub), d.sub);   // 기준은 늘 밝힌다
});

test('describe keeps resonance level while settling and still names the criteria', () => {
  const d = RR.describe(RR.judge({ win: RR.createWindow(), naturalT: 12, encounterT: 12.6 }), 0.6);
  assert.equal(d.level, 'danger');
  assert.equal(d.reason, '공진 위험 — 조우주기와 고유주기 차 0.6초');
  assert.ok(/조건 반영 중/.test(d.sub) && /잠정 기준/.test(d.sub), d.sub);
});

test('describe settled safe names the margin', () => {
  const d = RR.describe(RR.judge({ win: fill(RR.createWindow(), 0, 20, sine(2)) }), 3.24);
  assert.equal(d.level, 'safe');
  assert.equal(d.pill, '안전');
  assert.equal(d.reason, '잠정 기준 안 · 공진 여유 3.2초');
  assert.ok(/^최근 20초 RMS \d\.\d° · 잠정 기준/.test(d.sub), d.sub);
  assert.equal(d.max, '최근 20초 최대 2.0°');
});
