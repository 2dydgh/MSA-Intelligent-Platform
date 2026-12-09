// ── 감시 패널 — 실시간 / 6월 재생. /api/v1/watch/* 를 패널이 열려 있는 동안만 2.5 초마다 폴링 ──
// 보고 카드: 종류 · 해역 / 한 줄 / AI 조사 결과(접힘) / [확인][기각][더 조사]. 카드 누르면 근거를 3D 지도에.
// 순수 함수(statsLine·clockText·headLine·liveLines·statusLabel)는 node:test 공용.
(function (root) {
  'use strict';

  var KIND = { gap: 'AIS 끊김', encounter: '해상 조우', loiter: '배회' };

  var STATUS = { confirmed: '확인됨(의심 건)', dismissed: '기각됨(정상)', expired: '만료 — 24시간 판단 없음' };

  function statusLabel(status) { return STATUS[status] || status; }

  function statsLine(st) {
    var exp = st && st.expired ? ' · 만료 ' + st.expired : '';   // 실시간만 — 사람이 다 못 본 보고 수
    if (!st || !st.decided) return '아직 판단 없음' + exp;
    return '판단 ' + st.decided + '건 · 확인 ' + st.confirmed + ' (' + Math.round(st.precision * 100) + '%)' + exp;
  }

  function liveLines(s, nowMs) {
    var areas = s.areas || [];
    var on = areas.filter(function (a) { return a.receiving; });
    var off = areas.filter(function (a) { return !a.receiving; }).map(function (a) { return a.name; });
    var sub = '해역 ' + on.length + '/' + areas.length + ' 수신 중' + (off.length ? ' (' + off.join(' · ') + ' 수신 없음)' : '');
    if (!s.running) return { clock: '실시간 감시 꺼짐', sub: sub };
    var mins = s.next_scan_at ? Math.ceil((Date.parse(s.next_scan_at) - nowMs) / 60000) : 0;
    return { clock: mins > 0 ? '다음 훑기 ' + mins + '분 뒤' : '곧 훑기', sub: sub };
  }

  function clockText(iso) {
    return iso ? '재생 시각 ' + String(iso).slice(0, 16).replace('T', ' ') + ' UTC' : '재생 시각 —';
  }

  function headLine(s) {
    return '대기 후보 ' + (s.queued || 0) + ' · 열린 보고 ' + (s.open ? s.open.length : 0) + '/' + (s.quota || 5);
  }

  // ── 브라우저 전용 ──
  var _timer = null, _last = null, _busy = false, _mode = null;   // _mode: 패널이 보고 있는 모드(처음엔 서버가 돌리는 모드)
  var API = '/api/v1/watch';

  function $(id) { return document.getElementById(id); }

  function _visible() {
    var v = $('rightView-watch'), rp = $('rightPanel');
    return !!(v && rp && v.classList.contains('active') && rp.classList.contains('open'));
  }

  function _post(path, body) {
    return fetch(API + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) })
      .then(function (r) { return r.json(); });
  }

  function _drawReport(rep) {
    if (!root.EvidenceMap || !rep.answer || !Array.isArray(rep.answer.actions)) return;
    var draws = rep.answer.actions.filter(function (a) { return a && a.action === 'draw_evidence'; });
    root.EvidenceMap.clear();
    draws.forEach(root.EvidenceMap.draw);
    if (draws.length) root.EvidenceMap.fit();
  }

  function _answerHtml(rep) {
    var text = (rep.answer && rep.answer.text) || '';
    var E = root.ChatEvidence;
    if (!root.marked || !E || !text) return null;   // 답이 없는 보고(만료 등)는 접힘을 안 그린다
    return E.chipify(E.sanitize(root.marked.parse(E.safeSource(text))), rep.answer.evidence || {});
  }

  function _card(rep) {
    var c = document.createElement('div');
    var warn = rep.kind === 'gap' && /불가능/.test(rep.summary || '');
    c.className = 'feed-card watch-card' + (warn ? ' watch-warn' : '') + (rep.status !== 'open' ? ' watch-closed' : '');
    c.dataset.id = rep.id;

    var meta = document.createElement('div');
    meta.className = 'feed-meta';
    var k = document.createElement('span'); k.className = 'feed-alert-type'; k.textContent = (KIND[rep.kind] || rep.kind) + ' · ' + (rep.area || '');
    var t = document.createElement('span'); t.className = 'feed-time'; t.textContent = rep.at ? String(rep.at).slice(5, 16).replace('T', ' ') + ' UTC' : '';
    meta.appendChild(k); meta.appendChild(t);

    var title = document.createElement('div'); title.className = 'feed-title'; title.textContent = rep.title;
    var body = document.createElement('div'); body.className = 'feed-body'; body.textContent = rep.summary;
    c.appendChild(meta); c.appendChild(title); c.appendChild(body);

    if (rep.status === 'failed') {
      var f = document.createElement('div'); f.className = 'watch-status'; f.textContent = '조사 실패 — 정원에 넣지 않음';
      c.appendChild(f);
      return c;
    }

    var html = _answerHtml(rep);
    if (html !== null) {
      var d = document.createElement('details'); d.className = 'watch-answer';
      var sm = document.createElement('summary'); sm.textContent = 'AI 조사 결과';
      var div = document.createElement('div'); div.className = 'chat-msg-assistant'; div.innerHTML = html;
      d.appendChild(sm); d.appendChild(div); c.appendChild(d);
    }

    if (rep.status === 'open') {
      var row = document.createElement('div'); row.className = 'watch-actions';
      [['confirm', '확인'], ['dismiss', '기각'], ['more', '더 조사']].forEach(function (b) {
        var btn = document.createElement('button'); btn.type = 'button'; btn.dataset.act = b[0]; btn.textContent = b[1];
        btn.className = 'watch-btn' + (b[0] === 'confirm' ? ' watch-btn-primary' : '');
        row.appendChild(btn);
      });
      c.appendChild(row);
    } else {
      var s = document.createElement('div'); s.className = 'watch-status';
      s.textContent = statusLabel(rep.status);
      c.appendChild(s);
    }
    return c;
  }

  function render(s) {
    _last = s;
    var st = $('watchState'), dot = $('watchDot');
    st.textContent = s.state;
    dot.className = 'watch-dot' + (s.running ? ' on' : '') + (s.state === 'AI 조사 중' || s.state === '판단 대기' ? ' hold' : '');
    $('watchHead').classList.toggle('watch-hold', s.state === 'AI 조사 중' || s.state === '판단 대기');
    if (!_mode) _mode = s.mode;
    var live = s.mode === 'live';
    [['watchModeLive', 'live'], ['watchModeReplay', 'replay']].forEach(function (m) {
      var b = $(m[0]); if (b) b.setAttribute('aria-pressed', String(s.mode === m[1]));
    });
    if (live) {
      var L = liveLines(s, Date.now());
      $('watchClock').textContent = L.clock;
      $('watchSub').textContent = L.sub + (s.running || s.open.length ? ' · ' + headLine(s) : '');
      $('watchToggle').textContent = s.running ? '감시 멈춤' : '감시 시작';
    } else {
      $('watchClock').textContent = clockText(s.clock);
      $('watchSub').textContent = s.running || s.open.length ? headLine(s) + ' · 1초에 30분' : '6월 이력을 재생하며 AI 가 끊김·조우·배회를 먼저 조사합니다';
      $('watchToggle').textContent = s.running ? '정지' : '재생 시작';
    }
    $('watchStats').textContent = statsLine(s.stats);

    var badge = $('watchBadge');
    if (badge) { badge.textContent = s.open.length; badge.style.display = s.open.length ? '' : 'none'; }

    var list = $('watchList');
    var cards = s.open.concat(s.closed);
    // 열려 있는 '조사 결과' 접힘 상태는 다시 그려도 유지
    var openIds = {};
    list.querySelectorAll('.watch-card').forEach(function (c) { var d = c.querySelector('details'); if (d && d.open) openIds[c.dataset.id] = 1; });
    list.innerHTML = '';
    if (!cards.length) {
      var e = document.createElement('div'); e.className = 'feed-empty';
      e.textContent = !s.running ? '아직 보고 없음' : live ? 'AI 가 들어오는 AIS 를 보고 있습니다' : 'AI 가 재생 중인 기록을 보고 있습니다';
      list.appendChild(e);
      return;
    }
    cards.forEach(function (rep) {
      var c = _card(rep);
      var d = c.querySelector('details');
      if (d && openIds[rep.id]) d.open = true;
      list.appendChild(c);
    });
  }

  function refresh() {
    if (_busy) return;
    _busy = true;
    fetch(API + '/state' + (_mode ? '?mode=' + _mode : '')).then(function (r) { return r.json(); }).then(render)
      .catch(function () { $('watchState').textContent = '서버 응답 없음'; })
      .finally(function () { _busy = false; });
  }

  function _find(id) {
    return _last && _last.open.concat(_last.closed).filter(function (r) { return r.id === id; })[0];
  }

  function init() {
    if (!$('rightView-watch')) return;
    $('watchToggle').addEventListener('click', function () {
      var p = _last && _last.running ? _post('/stop')
        : _post('/start', _mode === 'live' ? { mode: 'live' } : { mode: 'replay', from: '2026-06-10T00:00Z' });
      p.then(render);
    });
    // 모드 전환 — 보고만 바꿔 보여 준다. 다른 모드가 돌고 있어도 '시작'을 눌러야 바뀐다(서버가 돌던 것을 멈춤)
    [['watchModeLive', 'live'], ['watchModeReplay', 'replay']].forEach(function (m) {
      var b = $(m[0]);
      if (b) b.addEventListener('click', function () { if (_mode !== m[1]) { _mode = m[1]; refresh(); } });
    });
    $('watchList').addEventListener('click', function (e) {
      var card = e.target.closest('.watch-card');
      var rep = card && _find(card.dataset.id);
      if (!rep) return;
      var chip = e.target.closest('.chat-ev');
      if (chip) { _drawReport(rep); if (root.EvidenceMap) root.EvidenceMap.focus(chip.getAttribute('data-rid')); return; }
      var btn = e.target.closest('.watch-btn');
      if (!btn) { if (!e.target.closest('summary')) _drawReport(rep); return; }
      if (btn.dataset.act === 'more') { if (root.ChatUI) root.ChatUI.investigate(rep); _drawReport(rep); return; }   // 챗을 먼저 열어야 fit 이 그 몫을 비운다
      btn.disabled = true;
      _post('/reports/' + encodeURIComponent(rep.id) + '/decision', { decision: btn.dataset.act }).then(render);
    });
    _timer = setInterval(function () { if (_visible()) refresh(); }, 2500);
    document.querySelector('.rail-icon[data-panel="watch"]').addEventListener('click', function () { setTimeout(refresh, 50); });
  }

  var api = { statsLine: statsLine, clockText: clockText, headLine: headLine, liveLines: liveLines, statusLabel: statusLabel,
    init: init, refresh: refresh };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.WatchPanel = api;
    document.addEventListener('DOMContentLoaded', init);
  }
})(typeof window !== 'undefined' ? window : this);
