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

test('verdict line parsed from the answer head', () => {
  assert.deepEqual(W.verdict('판정: 의심 낮음 — 정상 속도(10.6 kn), 도쿄만 수신 공백\n\n## 결론\n...'),
    { level: 'low', label: '의심 낮음', reason: '정상 속도(10.6 kn), 도쿄만 수신 공백' });
  assert.deepEqual(W.verdict('**판정: 의심 높음** - 불가능한 속력\n본문'), { level: 'high', label: '의심 높음', reason: '불가능한 속력' });
  assert.equal(W.verdict('## 판정\n판정: 판단 불가 — 항적 부족').level, 'unknown');
  assert.equal(W.verdict('결론: 의심 지표 아님'), null);   // 형식이 어긋나면 판정 줄 없이 전체 글만
  assert.equal(W.verdict(''), null);
});

test('report draws: the reported event only, unless a chip asks for one evidence', () => {
  const rep = { mmsi: ['111'], answer: { actions: [
    { action: 'draw_evidence', rid: 'focus', items: [{ type: 'gap', label: '111 · 57분' }] },
    { action: 'draw_evidence', rid: 'r3', items: [{ type: 'line', label: '111' }] },
    { action: 'draw_evidence', rid: 'r6', items: [{ type: 'gap', label: '222 · 41분' }, { type: 'gap', label: '111 · 57분' }] },
    { action: 'other' }] } };
  const d = W.reportDraws(rep);
  assert.deepEqual(d.map((a) => [a.rid, a.items.length]), [['focus', 1]]);   // 긴 항적·주변 끊김은 칩을 눌렀을 때만
  assert.deepEqual(W.reportDraws(rep, 'r6').map((a) => [a.rid, a.items.length]), [['focus', 1], ['r6', 2]]);
  assert.deepEqual(W.reportDraws({ answer: {} }), []);
});

const M = (found, min) => ({ found, min, trace: null });
const confirmedGap = (extra) => Object.assign({ id: 'L1', kind: 'gap', status: 'confirmed' }, extra);

test('search line: waiting for a replay', () => {
  assert.equal(W.searchLine(confirmedGap({})), '수색 재현 대기');
});

test('search line: excluded shows the reason', () => {
  assert.equal(W.searchLine(confirmedGap({ search: { excluded: '끊기기 전 5분 항적 없음', methods: {} } })),
    '수색 재현 제외 — 끊기기 전 5분 항적 없음');
});

test('search line: methods in fixed order, missing ones skipped', () => {
  const rep = confirmedGap({ search: { excluded: null, methods: { '지그재그': M(false, null), 'RL': M(false, null), '확장 사각': M(true, 14.2) } } });
  assert.equal(W.searchLine(rep), '수색 재현(직선 근사): 확장 사각 14.2분 · 지그재그 미발견 · RL 미발견');
});

test('search line: not a confirmed gap → nothing', () => {
  assert.equal(W.searchLine(confirmedGap({ status: 'open' })), null);
  assert.equal(W.searchLine(confirmedGap({ kind: 'loiter' })), null);
});

test('search summary: small n flagged, Wilson interval, approximation bias stated', () => {
  const line = W.searchSummary({ n: 2, methods: { '확장 사각': { k: 1, n: 2 }, 'RL': { k: 0, n: 2 } } });
  assert.ok(line.includes('n=2') && line.includes('확장 사각 50% [9–91%]') && line.includes('RL 0% [0–66%]') && line.includes('사례 수 부족'), line);
  assert.ok(line.includes('직선 근사') && line.includes('4–9%p 낮게'), line);
  assert.equal(W.searchSummary({ n: 0, methods: {} }), null);
  assert.equal(W.searchSummary(undefined), null);
});

test('old report without focus draws its own ship from the AI draws', () => {
  const rep = { mmsi: ['525110922'], answer: { actions: [
    { action: 'draw_evidence', rid: 'r6', items: [{ type: 'line', points: [[1, 2], [1, 3]], label: '525110922' }] },
    { action: 'draw_evidence', rid: 'r7', items: [{ type: 'gap', label: '563004446 · 66분' }, { type: 'gap', label: '525110922 · 46분' }] }] } };
  const d = W.reportDraws(rep);
  assert.deepEqual(d.map((a) => [a.rid, a.items.map((i) => i.label)]), [['focus', ['525110922', '525110922 · 46분']]]);
  const none = { mmsi: ['9'], answer: { actions: [{ action: 'draw_evidence', rid: 'r7', items: [{ type: 'gap', label: '1 · 3분' }] }] } };
  assert.deepEqual(W.reportDraws(none), []);
});

test('replay reports get a band saying it is June history, live ones none', () => {
  assert.equal(W.replayBand({ id: 'w12', at: '2026-06-10T03:40Z' }), '6월 기록 재생 · 2026-06-10 03:40 UTC · 지금 떠 있는 배 아님');
  assert.equal(W.replayBand({ id: 'w3' }), '6월 기록 재생 · 지금 떠 있는 배 아님');
  assert.equal(W.replayBand({ id: 'L3', at: '2026-12-10T00:50Z' }), null);
});
