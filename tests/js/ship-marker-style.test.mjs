import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const SMS = require('../../static/js/ship-marker-style.js');

test('isMoving treats null sog as stopped', () => {
  assert.equal(SMS.isMoving({ sog: null }), false);
  assert.equal(SMS.isMoving({}), false);
  assert.equal(SMS.isMoving({ sog: 0.49 }), false);
  assert.equal(SMS.isMoving({ sog: 0.5 }), true);
});

test('headingDeg falls back to cog then 0', () => {
  assert.equal(SMS.headingDeg({ heading: 45, cog: 90 }), 45);
  assert.equal(SMS.headingDeg({ heading: 511, cog: 90 }), 90);   // AIS "heading 없음"
  assert.equal(SMS.headingDeg({ heading: null, cog: 120 }), 120);
  assert.equal(SMS.headingDeg({ heading: null, cog: null }), 0);
  assert.equal(SMS.headingDeg({}), 0);
});

test('iconDataUrl draws arrow when moving and dot when stopped', () => {
  const a = decodeURIComponent(SMS.iconDataUrl('#7cc49c', true));
  const d = decodeURIComponent(SMS.iconDataUrl('#7cc49c', false));
  assert.match(a, /<path/);
  assert.match(d, /<circle/);
  for (const s of [a, d]) {
    assert.match(s, /#7cc49c/);
    assert.doesNotMatch(s, /linearGradient|feDropShadow|filter=/);
  }
});

test('iconDataUrl is cached per color+state', () => {
  assert.equal(SMS.iconDataUrl('#6fb7ef', true), SMS.iconDataUrl('#6fb7ef', true));
  assert.notEqual(SMS.iconDataUrl('#6fb7ef', true), SMS.iconDataUrl('#6fb7ef', false));
});
