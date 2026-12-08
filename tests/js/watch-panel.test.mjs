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
