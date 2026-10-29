// ── 선박 마커 규칙 — 모양은 '상태'를 말한다 ──
// 항해 중(SOG ≥ 0.5kn) = 진행 방향 화살표, 정지(정박·묘박) = 작은 원.
// 종류는 색(SHIP_COLORS)이 맡고, 장식(그라데이션·그림자·물결 점)은 없다.
(function (root) {
  'use strict';

  var MOVING_SOG_KN = 0.5;
  var OUTLINE = 'stroke="rgba(4,8,14,.75)" stroke-width="1.4"';

  function isMoving(ship) {
    return (ship.sog || 0) >= MOVING_SOG_KN;
  }

  // AIS heading 511 = 값 없음 → COG, 그것도 없으면 0
  function headingDeg(ship) {
    if (isFinite(ship.heading) && ship.heading !== null && ship.heading < 360) return ship.heading;
    if (isFinite(ship.cog) && ship.cog !== null) return ship.cog;
    return 0;
  }

  var cache = {};
  function iconDataUrl(colorHex, moving) {
    var key = colorHex + (moving ? '|a' : '|d');
    if (cache[key]) return cache[key];
    var svg = moving
      ? '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="24" viewBox="0 0 20 24">'
        + '<path d="M10,2 L17,21 L10,16.5 L3,21 Z" fill="' + colorHex + '" ' + OUTLINE + ' stroke-linejoin="round"/></svg>'
      : '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 12 12">'
        + '<circle cx="6" cy="6" r="3.6" fill="' + colorHex + '" ' + OUTLINE + '/></svg>';
    cache[key] = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    return cache[key];
  }

  var api = {
    MOVING_SOG_KN: MOVING_SOG_KN,
    isMoving: isMoving,
    headingDeg: headingDeg,
    iconDataUrl: iconDataUrl,
    ICON: { arrow: { w: 10, h: 12 }, dot: { w: 7, h: 7 } },
    SCALE: [5e5, 1.5, 1.5e7, 0.8],          // NearFarScalar 인자
    LABEL_MAX_M: { risk: 1.5e5, normal: 4e4 }
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;            // node:test
  } else {
    root.ShipMarkerStyle = api;      // browser global
  }
})(typeof window !== 'undefined' ? window : globalThis);
