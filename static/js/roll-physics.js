// ── 횡요 시뮬레이터 물리 보조식 ──
// 장면(roll-viewer)·판정(RollRisk)·상세 공진 분석이 같은 식을 쓰게 한 곳에 모은다.
(function (root) {
  'use strict';

  var G = 9.81;
  var MAX_ROLL_DEG = 35;   // 위험 기준 25° 가 실제로 나올 수 있게(전복 연출은 별도)
  // 공진 구간 경계는 판정과 한 곳(RollRisk.THRESHOLDS)에서 — 기준이 바뀌면 물리 증폭도 같이 바뀐다
  var RR = (typeof module !== 'undefined' && module.exports) ? require('./roll-risk.js') : root.RollRisk;

  // 조우주기 — 배가 파도를 만나는 주기. relAngleDeg = 파향 − 선수방위(0° = 뒤따르는 파, 180° = 마주 오는 파).
  function encounterPeriod(waveT, speedKt, relAngleDeg) {
    if (!waveT || waveT <= 0) return 0;
    var U = (speedKt || 0) * 0.5144;
    var mu = (relAngleDeg || 0) * Math.PI / 180;
    var denom = 1 - (2 * Math.PI * U * Math.cos(mu)) / (G * waveT);
    if (Math.abs(denom) < 0.02) return Infinity;   // 파도와 같은 속도로 함께 감
    return Math.abs(waveT / denom);
  }

  function usable(x) { return typeof x === 'number' && isFinite(x) && x > 0; }

  // 공진 증폭 — 조우주기가 고유 횡요주기에 가까울수록 흔들림이 쌓인다(판정 기준과 같은 경계).
  function resonanceMultiplier(naturalT, encounterT) {
    if (!usable(naturalT) || !usable(encounterT)) return 1.0;
    var d = Math.abs(encounterT - naturalT), T = RR.THRESHOLDS;
    if (d < T.resoDangerS) return 3.5;
    if (d < T.resoCautionS) return 1.8;
    return 1.0;
  }

  function clampRoll(deg) { return Math.max(-MAX_ROLL_DEG, Math.min(MAX_ROLL_DEG, deg)); }

  // 선종별 대표 치수(m) — AIS 길이·폭이 없거나 말이 안 될 때. 설계자 선택 대표값.
  var TYPE_DIMS = {
    cargo: [190, 32], tanker: [250, 44], passenger: [180, 30], fishing: [24, 7],
    military: [140, 17], tug: [30, 10], other: [60, 12]
  };

  // AIS 길이·폭이 말이 되면 그대로, 아니면 null (길이 1m·폭 > 길이 같은 값은 버린다)
  function aisDims(ship) {
    var L = parseFloat(ship && ship.length), B = parseFloat(ship && ship.beam);
    return (L >= 10 && L <= 450 && B >= 3 && B <= 70 && B < L) ? { lengthM: L, beamM: B } : null;
  }

  function shipDims(ship, typeKey) {
    var a = aisDims(ship);
    if (a) return a;
    var d = TYPE_DIMS[typeKey] || TYPE_DIMS.other;
    return { lengthM: d[0], beamM: d[1] };
  }

  // 고유 횡요주기 T = 0.85·B/√GM, GM ≈ 0.05·B — 폭은 믿을 만한 AIS 값일 때만, 아니면 선종 대표 주기
  function naturalRollPeriod(ship, fallbackT) {
    var a = aisDims(ship);
    return a ? 0.85 * a.beamM / Math.sqrt(0.05 * a.beamM) : fallbackT;
  }

  // 수면 격자 좌표를 배 둘레로 모은다 — 같은 꼭짓점 수로 가운데는 촘촘히(실제 축척에서 큰 배의 짧은 파장도 그려지게),
  // 바깥은 성기게. u ∈ [-half, half] 균등 → 같은 범위, 단조 증가. g(t) = a·t + (1−a)·t³
  function gradeCoord(u, half) {
    var t = Math.abs(u) / half, a = 0.12;
    var x = half * (a * t + (1 - a) * t * t * t);
    return u < 0 ? -x : x;
  }

  // 지금 장면 조정값(카메라·안개·항적·물보라)의 기준 선체 길이는 30 단위 — 실제 길이에 맞춰 곱한다.
  function sceneScale(lengthM) { return lengthM / 30; }

  // 흰 물마루 양(0..1) — 파 경사(H/λ) 2% 미만은 없음, 8% 이상은 가득. 잔잔하면 거품이 없다.
  function foamAmount(waveHeightM, wavelengthM) {
    if (!(wavelengthM > 0) || !(waveHeightM > 0)) return 0;
    return Math.max(0, Math.min(1, (waveHeightM / wavelengthM - 0.02) / 0.06));
  }

  // 실제 축척: 배는 장면에서 늘 30 단위로 정규화하고, 파도(m)를 배 길이에 맞춰 줄이거나 키운다.
  // 그러면 카메라·안개·항적 같은 조정값은 그대로 두고 배와 파도의 비율만 실제가 된다.
  // (파장·진폭을 1/s 로 → k×s, A÷s. Q·k·A 와 시간 ω 는 그대로.)
  function scaleWaves(waves, s) {
    return waves.map(function (w) {
      var o = {}; for (var key in w) o[key] = w[key];
      o.k = w.k * s;
      o.A = w.A / s;
      return o;
    });
  }

  // 기상 격자 칸 가운데 배에 가장 가까운 '바다' 칸. 해양 자료가 없는 칸(백엔드가 파주기 0 으로 줌)은 건너뛴다.
  // maxDeg(약 55 km) 보다 멀면 null — 격자 밖 바다에 엉뚱한 칸 값을 붙이지 않게.
  function nearestSeaCell(cells, lat, lng, maxDeg) {
    if (!cells || !cells.length) return null;
    var lim = maxDeg || 0.5, k = Math.cos(lat * Math.PI / 180), best = null, bd = lim * lim;
    for (var i = 0; i < cells.length; i++) {
      var c = cells[i];
      if (!(c.wave_period > 0)) continue;
      var dy = c.lat - lat, dx = (c.lng - lng) * k, d = dy * dy + dx * dx;
      if (d <= bd) { bd = d; best = c; }
    }
    return best;
  }

  var api = {
    MAX_ROLL_DEG: MAX_ROLL_DEG,
    encounterPeriod: encounterPeriod,
    resonanceMultiplier: resonanceMultiplier,
    clampRoll: clampRoll,
    TYPE_DIMS: TYPE_DIMS,
    aisDims: aisDims,
    shipDims: shipDims,
    naturalRollPeriod: naturalRollPeriod,
    gradeCoord: gradeCoord,
    sceneScale: sceneScale,
    scaleWaves: scaleWaves,
    foamAmount: foamAmount,
    nearestSeaCell: nearestSeaCell
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;            // node:test
  } else {
    root.RollPhysics = api;          // browser global
  }
})(typeof window !== 'undefined' ? window : globalThis);
