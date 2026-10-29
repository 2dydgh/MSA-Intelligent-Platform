// ── 충돌 위험 표시 규칙 — 지구·2D·배지·하단·패널이 같은 쌍을 보게 한다 ──
// 기준은 AI(ML) 판정. AI 가 꺼졌거나(ml.available === false) 낡았으면 CPA '위험'만
// 대신 쓴다 — 빈 AI 목록이 '위험 없음'처럼 보이면 안 되기 때문.
// CPA 백엔드의 등급 이름은 테마와 반대다('caution'=중간, 'warning'=최저). 대체 표시는
// 'danger' 만 쓰므로 그 혼동을 여기서 끊는다.
(function (root) {
  'use strict';

  var TIER_RANK = { caution: 1, warning: 2, danger: 3 };
  var ML_TIER = { 1: 'caution', 2: 'warning', 3: 'danger' };

  function ship(s) {
    return { mmsi: s.mmsi, name: s.name, lat: s.lat, lng: s.lng };
  }

  function pair(r, tier) {
    return { a: ship(r.ship_a), b: ship(r.ship_b), tier: tier, dcpa: r.dcpa_nm };
  }

  function select(collisionData) {
    var data = collisionData || {};
    var aiOff = !!(data.ml && data.ml.available === false);
    if (aiOff) {
      var cpa = (data.distance && data.distance.risks) || [];
      return {
        aiOff: true,
        source: 'cpa',
        pairs: cpa.filter(function (r) { return r.severity === 'danger'; })
                  .map(function (r) { return pair(r, 'danger'); })
      };
    }
    var ml = (data.ml && data.ml.risks) || [];
    return {
      aiOff: false,
      source: 'ml',
      pairs: ml.filter(function (r) { return ML_TIER[r.risk_level]; })
               .map(function (r) { return pair(r, ML_TIER[r.risk_level]); })
    };
  }

  // 넓게 볼 때 보이는 고리 쌍 수 = 레일 배지
  function alertCount(display) {
    return display.pairs.filter(function (p) { return p.tier !== 'caution'; }).length;
  }

  function shipTiers(pairs) {
    var tiers = {};
    pairs.forEach(function (p) {
      [p.a.mmsi, p.b.mmsi].forEach(function (m) {
        var k = String(m);
        if (!tiers[k] || TIER_RANK[p.tier] > TIER_RANK[tiers[k]]) tiers[k] = p.tier;
      });
    });
    return tiers;
  }

  // 항구에선 한 배가 여러 쌍에 걸려 선이 방사형으로 뻗는다 → 배당 가장 위험한 한 줄
  function oneLinePerShip(pairs) {
    var lined = {};
    return pairs.slice().sort(function (x, y) {
      return TIER_RANK[y.tier] - TIER_RANK[x.tier] || x.dcpa - y.dcpa;
    }).filter(function (p) {
      var a = String(p.a.mmsi), b = String(p.b.mmsi);
      if (lined[a] || lined[b]) return false;
      lined[a] = lined[b] = true;
      return true;
    });
  }

  var api = {
    TIER_RANK: TIER_RANK,
    select: select,
    alertCount: alertCount,
    shipTiers: shipTiers,
    oneLinePerShip: oneLinePerShip
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;            // node:test
  } else {
    root.RiskDisplay = api;          // browser global
  }
})(typeof window !== 'undefined' ? window : globalThis);
