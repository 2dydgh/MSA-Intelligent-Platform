// ── 상단 바: 통계 알약 + 상태 알약 ──
// 재연결·이력 로딩·AIS 스냅샷·AI 꺼짐 같은 상태를 화면 전체를 덮는 로더 대신 상단 바의
// 작은 알약으로 보인다. 카메라와 지도는 그대로 둔다.
(function (root) {
  'use strict';

  var TONE_RANK = { danger: 0, caution: 1, info: 2 };

  // 같은 key 는 교체, text === null 이면 제거. 입력 배열은 건드리지 않는다.
  function applyStatus(list, key, text, tone) {
    var out = list.filter(function (s) { return s.key !== key; });
    if (text === null || text === undefined) return out;
    var i = list.findIndex(function (s) { return s.key === key; });
    var entry = { key: key, text: text, tone: tone || 'info' };
    if (i >= 0) out.splice(i, 0, entry); else out.push(entry);   // 교체는 제자리
    return out;
  }

  // danger > caution > info, 같은 순위는 들어온 순서 (Array.sort 는 안정 정렬)
  function orderStatuses(list) {
    return list.slice().sort(function (a, b) { return TONE_RANK[a.tone] - TONE_RANK[b.tone]; });
  }

  var api = { applyStatus: applyStatus, orderStatuses: orderStatuses };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;            // node:test
    return;
  }

  // ── DOM ──
  var _statuses = [];
  var PILL_ID = { ships: 'tbShips', aircraft: 'tbAircraft', satellites: 'tbSats' };

  api.status = function (key, text, tone) {
    _statuses = applyStatus(_statuses, key, text, tone);
    var box = document.getElementById('tbStatus');
    if (!box) return;
    box.textContent = '';
    orderStatuses(_statuses).forEach(function (s) {
      var el = document.createElement('span');
      el.className = 'tb-status tone-' + s.tone;
      el.textContent = s.text;
      box.appendChild(el);
    });
  };

  api.setCount = function (key, n) {
    var pill = document.getElementById(PILL_ID[key]);
    var b = pill && pill.querySelector('b');
    if (b) b.textContent = Number(n || 0).toLocaleString('ko-KR');
  };

  // 항공기·위성 알약은 그 레이어를 켰을 때만 (선박은 항상)
  api.syncLayers = function () {
    ['aircraft', 'satellites'].forEach(function (layer) {
      var chip = document.querySelector('.layer-chip[data-layer="' + layer + '"]');
      var pill = document.getElementById(PILL_ID[layer]);
      if (pill) pill.hidden = !(chip && chip.classList.contains('active'));
    });
  };

  if (root.EventBus) {
    EventBus.on('ships:updated', function (d) { api.setCount('ships', (d.ships || []).length); });
    EventBus.on('aircraft:updated', function (d) { api.setCount('aircraft', (d.aircraft || []).length); });
  }

  root.TopBar = api;
})(typeof window !== 'undefined' ? window : globalThis);
