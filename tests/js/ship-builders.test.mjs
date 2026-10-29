import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const SB = require('../../static/js/ship-builders.js');

const full = { file: 'cargo-x.glb', title: 'Cargo X', author: 'someone', license: 'CC BY 4.0', url: 'https://example.org/x' };

test('modelFor returns null without credits', () => {
  assert.equal(SB.modelFor('cargo', null), null);
  assert.equal(SB.modelFor('cargo', {}), null);
  assert.equal(SB.modelFor('tanker', { cargo: full }), null);   // 다른 선종 항목만 있음
});

test('modelFor requires file license author', () => {
  for (const missing of ['file', 'license', 'author']) {
    const entry = { ...full, [missing]: '' };
    assert.equal(SB.modelFor('cargo', { cargo: entry }), null, missing);
  }
});

test('modelFor builds models path', () => {
  const r = SB.modelFor('cargo', { cargo: full });
  assert.equal(r.url, 'models/ships/cargo-x.glb');
  assert.deepEqual(r.credit, full);
});
