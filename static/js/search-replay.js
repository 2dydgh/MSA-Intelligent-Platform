// ── 수색 재현 장면 — UniTower 2D 수색 평가(learn/eval_cases.py)가 기록한 드론·표적 자취를 3D 지도에 다시 튼다 ──
// 계산 없음: 기록을 따라 그리기만. 그리기는 감시 근거 층(evidence-map.js, 3D 전용)에 맡긴다.
// 순수 함수(frameAt·endNote)는 node:test 공용.
(function (root) {
  'use strict';

  var ORDER = ['확장 사각', '확률 추종', '지그재그', 'RL'];
  var STEPS = 120, PLAY_MS = 40000;   // 20분(10초 × 120)을 40초에

  function frameAt(trace, k) {
    var tg = trace.target, last = tg.length - 1, kk = Math.max(0, Math.min(k, last));
    var f = trace.found_step, hit = f !== null && f !== undefined && k >= f;
    // 표적 이름은 지금 위치 점에 — 찾은 뒤엔 같은 자리에 '발견' 라벨이 서므로 비킨다(라벨 겹침)
    var items = [{ type: 'gap', from: tg[0], to: tg[last] }, hit ? { type: 'point', at: tg[kk] } : { type: 'point', at: tg[kk], label: '표적(직선 근사)' }];
    trace.drones.forEach(function (d) {
      var j = Math.min(kk, d.length - 1);
      if (j >= 1) items.push({ type: 'line', points: d.slice(0, j + 1) });
      items.push({ type: 'point', at: d[j] });
    });
    if (hit) {
      items.push({ type: 'point', at: tg[Math.min(f, last)], label: (f * trace.dt / 60).toFixed(1) + '분에 발견', warn: true });
    }
    return { action: 'draw_evidence', rid: 'replay', kind: 'search', items: items };
  }

  function endNote(trace, k) {
    return (k >= STEPS && (trace.found_step === null || trace.found_step === undefined)) ? '20분 안에 못 찾음' : null;
  }

  // ── 브라우저 전용 ──
  var _rep = null, _method = null, _k = 0, _timer = null;

  function $(id) { return document.getElementById(id); }
  function _trace() { return _rep.search.methods[_method].trace; }
  function _max() { var t = _trace(); return t.found_step !== null && t.found_step !== undefined ? t.found_step : STEPS; }

  function _render() {
    var E = root.EvidenceMap;
    if (!E || !_rep) return;
    E.clear(true);   // 흐림·띠는 유지(걸음마다 다시 그림)
    if (root.WatchPanel) root.WatchPanel.reportDraws(_rep).forEach(E.draw);   // 끊긴 자리·직전 항적이 맥락
    E.draw(frameAt(_trace(), _k));
    $('srSlider').value = _k;
    var m = Math.floor(_k * 10 / 60), s = (_k * 10) % 60;
    $('srTime').textContent = m + ':' + (s < 10 ? '0' : '') + s + ' / 20:00';
    $('srEnd').textContent = endNote(_trace(), _k) || '';
  }

  function _stop() { if (_timer) { clearInterval(_timer); _timer = null; } $('srPlay').textContent = '재생'; }

  function _play() {
    if (_timer) { _stop(); return; }
    if (_k >= _max()) _k = 0;
    $('srPlay').textContent = '멈춤';
    _timer = setInterval(function () {
      _k += 1;
      if (_k >= _max()) { _k = _max(); _render(); _stop(); return; }
      _render();
    }, PLAY_MS / STEPS);
  }

  function _pick(m) {
    _stop(); _method = m; _k = 0;
    Array.prototype.forEach.call($('srChips').children, function (b) { b.setAttribute('aria-pressed', b.dataset.m === m ? 'true' : 'false'); });
    $('srSlider').max = _max();
    _render();
  }

  // 상태 폴링엔 자취가 빠져 있다(cases.slim) — 열 때 한 보고 것만 받아 온다
  function open(rep) {
    if (!rep) return;
    fetch('/api/v1/watch/cases/' + encodeURIComponent(rep.id) + '/search')
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (sr) { if (sr) _show(Object.assign({}, rep, { search: sr })); })
      .catch(function () {});
  }

  function _show(rep) {
    var ms = rep && rep.search && rep.search.methods;
    if (!ms) return;
    _rep = rep;
    var names = ORDER.filter(function (m) { return ms[m] && ms[m].trace; });
    if (!names.length) return;
    var chips = $('srChips'); chips.innerHTML = '';
    names.forEach(function (m) {
      var b = document.createElement('button'); b.type = 'button'; b.className = 'sr-chip'; b.dataset.m = m;
      b.textContent = m + (ms[m].found ? ' ' + Number(ms[m].min).toFixed(1) + '분' : ' 미발견');
      b.addEventListener('click', function () { _pick(m); });
      chips.appendChild(b);
    });
    $('srTitle').textContent = '수색 재현 · ' + (rep.title || rep.id);
    $('sr2d').hidden = !(typeof root.currentMapMode !== 'undefined' && root.currentMapMode === '2d');
    $('searchReplay').hidden = false;
    if (root.EvidenceMap) {   // 시뮬레이션 장면 — 지금 배는 흐리게, 6월 재생 사건이면 띠도
      var bandText = root.WatchPanel && root.WatchPanel.replayBand(rep);
      if (bandText) root.EvidenceMap.band(bandText);
      root.EvidenceMap.dimLive(true);
    }
    _pick(names[0]);
    if (root.EvidenceMap) root.EvidenceMap.fit();
  }

  function close() {
    if (!_rep) return;
    _stop();
    $('searchReplay').hidden = true;
    if (root.WatchPanel) root.WatchPanel.drawReport(_rep);   // 사건 그림으로 돌아가며 흐림·띠도 보고에 맞춰 다시
    _rep = null;
  }

  function init() {
    if (!$('searchReplay')) return;
    $('srPlay').addEventListener('click', _play);
    $('srClose').addEventListener('click', close);
    $('srSlider').addEventListener('input', function () { _stop(); _k = Number(this.value); _render(); });
  }

  var api = { frameAt: frameAt, endNote: endNote, open: open, close: close };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.SearchReplay = api;
    document.addEventListener('DOMContentLoaded', init);
  }
})(typeof window !== 'undefined' ? window : this);
