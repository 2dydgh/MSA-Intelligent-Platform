import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const TB = require('../../static/js/top-bar.js');

test('applyStatus replaces same key', () => {
  let list = TB.applyStatus([], 'ws', '재연결 중…', 'caution');
  list = TB.applyStatus(list, 'ws', '연결 끊김', 'danger');
  assert.equal(list.length, 1);
  assert.deepEqual(list[0], { key: 'ws', text: '연결 끊김', tone: 'danger' });
});

test('applyStatus with null removes', () => {
  let list = TB.applyStatus([], 'ws', '재연결 중…', 'caution');
  list = TB.applyStatus(list, 'history', '이력 불러오는 중…', 'info');
  list = TB.applyStatus(list, 'ws', null);
  assert.deepEqual(list.map(s => s.key), ['history']);
});

test('applyStatus does not mutate its input', () => {
  const before = TB.applyStatus([], 'ws', 'a', 'info');
  TB.applyStatus(before, 'ws', null);
  assert.equal(before.length, 1);
});

test('orderStatuses puts danger before caution before info', () => {
  let list = [];
  list = TB.applyStatus(list, 'history', 'h', 'info');
  list = TB.applyStatus(list, 'ai', 'a', 'caution');
  list = TB.applyStatus(list, 'err', 'e', 'danger');
  assert.deepEqual(TB.orderStatuses(list).map(s => s.key), ['err', 'ai', 'history']);
});

test('orderStatuses keeps insertion order within a tone', () => {
  let list = [];
  list = TB.applyStatus(list, 'feed', 'f', 'caution');
  list = TB.applyStatus(list, 'ai', 'a', 'caution');
  list = TB.applyStatus(list, 'ws', 'w', 'caution');
  assert.deepEqual(TB.orderStatuses(list).map(s => s.key), ['feed', 'ai', 'ws']);
});
