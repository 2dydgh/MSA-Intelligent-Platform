import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Intro = require('../../static/js/intro.js');

const at = (h, m = 0) => new Date(Date.UTC(2026, 9, 29, h, m));

test('duskCameraLon wraps into [-180,180)', () => {
  assert.equal(Intro.duskCameraLon(at(12)), 60);        // 직하점 0° → 저녁 경계 90° → 카메라 60°
  assert.equal(Intro.duskCameraLon(at(0)), -120);       // 240° → -120°
  assert.equal(Intro.duskCameraLon(at(23, 50)), -117.5);
  for (let h = 0; h < 24; h++) {
    const lon = Intro.duskCameraLon(at(h, 30));
    assert.ok(lon >= -180 && lon < 180, `h=${h} lon=${lon}`);
  }
});

test('statusText connecting', () => {
  assert.equal(Intro.statusText('connecting'), 'AIS 연결 중');
});

test('statusText live count', () => {
  assert.equal(Intro.statusText('received', { count: 1234, feedStatus: 'live' }), '선박 1,234척 수신');
});

test('statusText fallback stamps KST snapshot', () => {
  const snapshotMs = Date.UTC(2026, 5, 19, 5, 30);     // KST 06-19 14:30
  assert.equal(Intro.statusText('received', { count: 900, feedStatus: 'fallback', snapshotMs }),
    '실시간 끊김 · 06-19 14:30 스냅샷');
});

test('statusText down', () => {
  assert.equal(Intro.statusText('received', { count: 0, feedStatus: 'down' }), '실시간 끊김 · 재연결 대기');
});
