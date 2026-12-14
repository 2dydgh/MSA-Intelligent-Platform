// ── 자동 품질 단계 ──
// 기종을 모르는 PC(내장 그래픽 포함)에서 횡요 장면이 30fps 아래로 떨어지면 무거운 효과부터 끈다.
// 단계는 누적이고 세션 중엔 올라가기만 한다(오르내리며 깜빡이지 않게).
(function (root) {
  'use strict';

  var TIERS = ['full', 'no-bloom', 'half-reflection', 'no-shadows', 'simple-foam'];
  var MIN_SAMPLES = 30, TARGET_FPS = 30;

  function median(xs) {
    var s = xs.slice().sort(function (a, b) { return a - b; }), m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  // fpsSamples = 프레임마다 1/dt. 표본이 모자라면 판단하지 않는다.
  function decide(fpsSamples, tier) {
    if (fpsSamples.length < MIN_SAMPLES) return tier;
    return median(fpsSamples) < TARGET_FPS ? Math.min(tier + 1, TIERS.length - 1) : tier;
  }

  var api = { TIERS: TIERS, decide: decide };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;            // node:test
  } else {
    root.QualityTiers = api;         // browser global
  }
})(typeof window !== 'undefined' ? window : globalThis);
