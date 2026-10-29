import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const QT = require('../../static/js/quality-tiers.js');

test('tiers are cumulative from full to simple foam', () => {
  assert.deepEqual(QT.TIERS, ['full', 'no-bloom', 'half-reflection', 'no-shadows', 'simple-foam']);
});

test('decide keeps tier with too few samples', () => {
  assert.equal(QT.decide(Array(29).fill(10), 0), 0);
  assert.equal(QT.decide([], 2), 2);
});

test('decide steps down when median under 30', () => {
  assert.equal(QT.decide(Array(40).fill(20), 0), 1);
  const samples = [...Array(20).fill(25), ...Array(15).fill(60)];   // 중앙값 25 — 가끔 빠른 프레임은 무시
  assert.equal(QT.decide(samples, 1), 2);
});

test('decide caps at last tier', () => {
  assert.equal(QT.decide(Array(40).fill(5), 4), 4);
});

test('decide keeps tier at 30fps or more', () => {
  assert.equal(QT.decide(Array(40).fill(30), 0), 0);
  assert.equal(QT.decide(Array(40).fill(58), 3), 3);   // 세션 중엔 다시 올라가지 않는다
});
