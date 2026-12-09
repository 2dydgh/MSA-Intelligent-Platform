import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const W = require('../../static/js/watch-panel.js');

test('stats line shows precision per event, or nothing yet', () => {
  assert.equal(W.statsLine({ decided: 12, confirmed: 7, precision: 0.5833 }), '판단 12건 · 확인 7 (58%)');
  assert.equal(W.statsLine({ decided: 0, confirmed: 0, precision: null }), '아직 판단 없음');
});

test('clock and head lines', () => {
  assert.equal(W.clockText('2026-06-16T03:00:00+00:00'), '재생 시각 2026-06-16 03:00 UTC');
  assert.equal(W.headLine({ queued: 14, open: [1, 2, 3], quota: 5 }), '대기 후보 14 · 열린 보고 3/5');
});

test('live lines show next scan and silent areas', () => {
  const s = { mode: 'live', running: true, next_scan_at: '2026-12-09T01:10:00+00:00',
    areas: [{ name: '인천', ships: 77, receiving: true }, { name: '부산', ships: 0, receiving: false }, { name: '상하이', ships: 2, receiving: false }] };
  const r = W.liveLines(s, Date.parse('2026-12-09T01:03:00Z'));
  assert.equal(r.clock, '다음 훑기 7분 뒤');   // 상태 줄이 이미 '실시간 감시 중'
  assert.equal(r.sub, '해역 1/3 수신 중 (부산 · 상하이 수신 없음)');
  assert.equal(W.liveLines({ mode: 'live', running: false, areas: [] }, 0).clock, '실시간 감시 꺼짐');
  assert.equal(W.liveLines({ mode: 'live', running: true, next_scan_at: '2026-12-09T01:00:00+00:00', areas: [] }, Date.parse('2026-12-09T01:03:00Z')).clock, '곧 훑기');
});

test('status labels incl. expired', () => {
  assert.equal(W.statusLabel('expired'), '만료 — 24시간 판단 없음');
  assert.equal(W.statusLabel('confirmed'), '확인됨(의심 건)');
  assert.equal(W.statsLine({ decided: 2, confirmed: 1, precision: 0.5, expired: 3 }), '판단 2건 · 확인 1 (50%) · 만료 3');
  assert.equal(W.statsLine({ decided: 0, confirmed: 0, precision: null, expired: 1 }), '아직 판단 없음 · 만료 1');
});
