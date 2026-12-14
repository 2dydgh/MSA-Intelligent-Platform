// ── 횡요 위험 판정 (잠정 기준) ──
// 화면의 주인공 "이 배가 위험하게 흔들리나". 기준 숫자는 여기 한 곳에만 둔다 — 전문가 검토로
// 확정되면 THRESHOLDS 만 바꾼다. 근거: 컨테이너 고박 설계 전제 횡요 22~30°, NORDFORSK(1987)
// 상선 RMS 6°, IMO IS Code 정상 경사 16°, IMO MSC.1/Circ.1228 동조 횡요.
(function (root) {
  'use strict';

  var THRESHOLDS = {
    dangerMaxDeg: 25, cautionMaxDeg: 15, cautionRmsDeg: 6,
    resoDangerS: 1.0, resoCautionS: 2.5,
    windowS: 90, minSpanS: 10
  };
  var RANK = { safe: 0, caution: 1, danger: 2 };

  function createWindow() { return { samples: [] }; }

  function push(win, tSec, rollDeg) {
    win.samples.push([tSec, rollDeg]);
    var cutoff = tSec - THRESHOLDS.windowS;
    while (win.samples.length && win.samples[0][0] < cutoff) win.samples.shift();
  }

  function reset(win) { win.samples.length = 0; }

  function stats(win) {
    var s = win.samples, n = s.length;
    if (!n) return { spanS: 0, rms: 0, maxAbs: 0 };
    var sq = 0, max = 0;
    for (var i = 0; i < n; i++) {
      sq += s[i][1] * s[i][1];
      max = Math.max(max, Math.abs(s[i][1]));
    }
    return { spanS: s[n - 1][0] - s[0][0], rms: Math.sqrt(sq / n), maxAbs: max };
  }

  function usable(x) { return typeof x === 'number' && isFinite(x) && x > 0; }
  function higher(a, b) { return RANK[b] > RANK[a] ? b : a; }

  // 단계 = 공진 단계와 횡요각 단계 중 높은 쪽. 이유 = 주의 이상에 걸린 조건 전부 — 단계를 정한(높은) 이유가 먼저,
  // 같은 단계끼리는 공진 → 최대 → RMS 순. 판정 카드는 첫 이유만 보인다.
  function judge(opts) {
    var T = THRESHOLDS, st = stats(opts.win), level = 'safe', found = [];
    function hit(lvl, text) { level = higher(level, lvl); found.push({ lvl: lvl, text: text }); }

    if (usable(opts.naturalT) && usable(opts.encounterT)) {
      var d = Math.abs(opts.encounterT - opts.naturalT);
      if (d < T.resoDangerS) hit('danger', '공진 위험 — 조우주기와 고유주기 차 ' + d.toFixed(1) + '초');
      else if (d < T.resoCautionS) hit('caution', '공진 근접 — 조우주기와 고유주기 차 ' + d.toFixed(1) + '초');
    }

    var settling = st.spanS < T.minSpanS;
    if (!settling) {
      var span = Math.round(st.spanS);
      if (st.maxAbs >= T.cautionMaxDeg) {
        hit(st.maxAbs >= T.dangerMaxDeg ? 'danger' : 'caution', '최근 ' + span + '초 최대 ' + st.maxAbs.toFixed(1) + '°');
      }
      if (st.rms >= T.cautionRmsDeg) hit('caution', '최근 ' + span + '초 RMS ' + st.rms.toFixed(1) + '°');
    }
    var reasons = found
      .map(function (f, i) { return { r: RANK[f.lvl], i: i, text: f.text }; })
      .sort(function (a, b) { return b.r - a.r || a.i - b.i; })
      .map(function (f) { return f.text; });
    return { level: level, settling: settling, reasons: reasons, stats: st };
  }

  // 판정 카드 문구 — 표본이 모자라고(settling) 걸린 조건도 없으면 '판정 중'(중립). 공진은 표본 없이도 바로 단계를 낸다.
  // 잠정 기준은 늘 밝힌다.
  var LEVEL_KO = { safe: '안전', caution: '주의', danger: '위험', pending: '판정 중' };
  function describe(r, marginS) {
    var T = THRESHOLDS, st = r.stats, span = Math.round(st.spanS);
    var basis = '잠정 기준(주의 ' + T.cautionMaxDeg + '° / 위험 ' + T.dangerMaxDeg + '°)';
    var pending = r.settling && !r.reasons.length;
    var level = pending ? 'pending' : r.level;
    var reason = r.reasons[0] || (pending ? '조건 반영 중…'
      : '잠정 기준 안' + (typeof marginS === 'number' && isFinite(marginS) ? ' · 공진 여유 ' + marginS.toFixed(1) + '초' : ''));
    var sub = r.settling
      ? (pending ? '최근 ' + T.minSpanS + '초를 모은 뒤 판정 · ' : '조건 반영 중… · ') + basis
      : '최근 ' + span + '초 RMS ' + st.rms.toFixed(1) + '° · ' + basis;
    return { level: level, pill: LEVEL_KO[level], reason: reason, sub: sub, max: '최근 ' + span + '초 최대 ' + st.maxAbs.toFixed(1) + '°' };
  }

  // 판정 카드 흐름선 — SVG polyline points. 가로 = 최근 windowS초(오른쪽 끝 = 지금), 세로 = ±maxDeg(위 = +).
  // 픽셀 열마다 그 열의 마지막 표본 하나만 남긴다(10 Hz × 90초 → 카드 폭만큼).
  function sparkPoints(win, width, height, maxDeg) {
    var s = win.samples, n = s.length;
    if (!n) return '';
    maxDeg = maxDeg || 35;
    var t0 = s[n - 1][0] - THRESHOLDS.windowS, mid = height / 2;
    var out = [], lastCol = -1;
    for (var i = 0; i < n; i++) {
      var x = Math.max(0, (s[i][0] - t0) / THRESHOLDS.windowS * width);
      var y = Math.max(0, Math.min(height, mid - s[i][1] / maxDeg * mid));
      var pt = +x.toFixed(1) + ',' + +y.toFixed(1);
      var col = Math.floor(x);
      if (col === lastCol) out[out.length - 1] = pt; else out.push(pt);
      lastCol = col;
    }
    return out.join(' ');
  }

  var api = {
    THRESHOLDS: THRESHOLDS, createWindow: createWindow, push: push, reset: reset,
    stats: stats, judge: judge, describe: describe, sparkPoints: sparkPoints
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;            // node:test
  } else {
    root.RollRisk = api;             // browser global
  }
})(typeof window !== 'undefined' ? window : globalThis);
