// ── 감시 패널 — 실시간 / 6월 재생. /api/v1/watch/* 를 패널이 열려 있는 동안만 2.5 초마다 폴링 ──
// 보고 카드: 종류 · 해역 / 한 줄 / AI 조사 결과(접힘) / [확인][기각][더 조사]. 카드 누르면 근거를 3D 지도에.
// 순수 함수(statsLine·clockText·headLine·liveLines·statusLabel·verdict·reportDraws)는 node:test 공용.
(function (root) {
  'use strict';

  var KIND = { gap: 'AIS 끊김', encounter: '해상 조우', loiter: '배회', collision: '충돌 위험' };

  // ── 충돌 위험(부산 관제 해역, backend/analyst/collision_watch.py) — 규칙 사실 한 줄 · AI 판정 · 접힌 경보 ──
  var SEV = { danger: '위험', caution: '경고', warning: '주의' };
  var ENC = { 'head-on': '마주 옴', crossing: '교차', overtaking: '추월' };
  function collisionLine(rep) {
    var r = rep.rule || {};
    var t = r.tcpa_min < 1 ? '1분 안' : Math.round(r.tcpa_min) + '분 뒤';
    return [SEV[r.severity] || r.severity, '최근접 ' + Number(r.dcpa_nm).toFixed(2) + '해리', t, ENC[r.encounter] || r.encounter].join(' · ');
  }
  function verdictLabel(rep) {
    var v = rep.verdict;
    if (!v) return 'AI 판정 대기';
    return /^조사/.test(v) ? 'AI ' + v : 'AI: ' + v;
  }
  function collapsedSummary(col) {
    var xs = (col && col.collapsed) || [];
    if (!xs.length) return null;
    var n = {}; xs.forEach(function (r) { n[r.collapsed] = (n[r.collapsed] || 0) + 1; });
    return '접힌 경보 ' + xs.length + ' — ' + Object.keys(n).map(function (k) { return k + ' ' + n[k]; }).join(' · ');
  }
  function budgetLine(col) {
    return '충돌 위험 · 부산 관제 해역(북항 안쪽 제외) · 정원 ' + col.shown_last_hour + '/' + col.budget + ' (지난 1시간)';
  }
  function _collisionFocus(rep) {   // 두 배 위치 + 지금 침로·속력으로 10분 뒤까지 선
    var items = [];
    (rep.ships || []).forEach(function (s) {
      var nm = (s.sog || 0) * 10 / 60, rad = (s.cog || 0) * Math.PI / 180;
      var to = [s.lat + nm * Math.cos(rad) / 60, s.lng + nm * Math.sin(rad) / (60 * Math.cos(s.lat * Math.PI / 180))];
      items.push({ type: 'line', points: [[s.lat, s.lng], to] });
      items.push({ type: 'point', at: [s.lat, s.lng], label: String(s.mmsi), warn: (rep.rule || {}).severity === 'danger' });
    });
    return { action: 'draw_evidence', rid: 'focus', kind: 'collision', items: items };
  }

  var STATUS = { confirmed: '확인됨(의심 건)', dismissed: '기각됨(정상)', expired: '만료 — 24시간 판단 없음' };

  function statusLabel(status) { return STATUS[status] || status; }

  // AI 답 첫머리의 `판정: 의심 높음|의심 낮음|판단 불가 — 이유` — 형식이 어긋나면 null(전체 글만 보임)
  var LEVEL = { '의심 높음': 'high', '의심 낮음': 'low', '판단 불가': 'unknown' };
  function verdict(text) {
    var m = /판정\s*[:：]\s*(?:\*\*)?\s*(의심 높음|의심 낮음|판단 불가)\s*(?:\*\*)?\s*[—–-]+\s*([^\n]+)/.exec(String(text || '').slice(0, 400));
    return m ? { level: LEVEL[m[1]], label: m[1], reason: m[2].replace(/\*\*/g, '').trim() } : null;
  }

  // 지도에 그릴 근거 — 기본은 보고 사건만('focus': 끊긴 구간 + 직전·직후 30분 항적). 몇 시간 치 항적·주변 배 끊김은
  // 무엇을 볼지 흐려서, 본문 칩(r6 등)을 눌렀을 때 그 근거만 더한다.
  function reportDraws(rep, rid) {
    var acts = (rep && rep.answer && Array.isArray(rep.answer.actions)) ? rep.answer.actions : [];
    var out = acts.filter(function (a) {
      return a && a.action === 'draw_evidence' && (a.rid === 'focus' || (rid && a.rid === rid));
    });
    if (out.some(function (a) { return a.rid === 'focus'; })) return out;
    if (rep && rep.kind === 'collision' && Array.isArray(rep.ships)) return [_collisionFocus(rep)].concat(out);
    // 포커스가 생기기 전 옛 보고 — AI 가 그린 것 중 보고 배(MMSI) 항목만 모아 포커스로 (backend/analyst/cases.py 와 같은 규칙)
    var m = String(((rep && rep.mmsi) || [''])[0]);
    var mine = !m ? [] : acts.filter(function (a) { return a && a.action === 'draw_evidence'; })
      .reduce(function (xs, a) { return xs.concat(a.items || []); }, [])
      .filter(function (it) { var l = String(it.label || ''); return l === m || l.indexOf(m + ' ·') === 0; });
    return mine.length ? [{ action: 'draw_evidence', rid: 'focus', kind: rep.kind, items: mine }].concat(out) : out;
  }

  // UniTower 수색 재현(learn/eval_cases.py) 결과 — 확인된 끊김 보고에만. 방법 순서 고정, 없는 방법은 건너뜀
  var SEARCH_ORDER = ['확장 사각', '확률 추종', '지그재그', 'RL'];

  function searchLine(rep) {
    if (!rep || rep.kind !== 'gap' || rep.status !== 'confirmed') return null;
    var r = rep.search;
    if (!r) return '수색 재현 대기';
    if (r.excluded) return '수색 재현 제외 — ' + r.excluded;
    var parts = SEARCH_ORDER.filter(function (m) { return r.methods && r.methods[m]; }).map(function (m) {
      var x = r.methods[m];
      return m + (x.found ? ' ' + Number(x.min).toFixed(1) + '분' : ' 미발견');
    });
    return '수색 재현(직선 근사): ' + parts.join(' · ');
  }

  function _wilson(k, n) {   // 95% 구간(%) — 사례가 적을 때 정규 근사보다 덜 터무니없다
    var z = 1.96, p = k / n, d = 1 + z * z / n, c = (p + z * z / (2 * n)) / d;
    var h = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d;
    return [Math.round((c - h) * 100), Math.round((c + h) * 100)];
  }

  // 서버가 센 실시간 확인 끊김 전체(search_counts: {n, methods: {방법: {k, n}}}) — 재생(6월)은 강화학습 학습 기간과 겹쳐 뺀다.
  // 직선 근사 편향은 learn/results/approx.json 실측(합성 2,000판, 기준선 3개: −4.4~−8.7%p)
  function searchSummary(sc) {
    if (!sc || !sc.n) return null;
    var parts = SEARCH_ORDER.map(function (m) {
      var c = sc.methods && sc.methods[m];
      if (!c || !c.n) return null;
      var ci = _wilson(c.k, c.n);
      return m + ' ' + Math.round(c.k / c.n * 100) + '% [' + ci[0] + '–' + ci[1] + '%]';
    }).filter(Boolean);
    return '수색 재현(직선 근사) n=' + sc.n + ' · ' + parts.join(' · ') + (sc.n < 20 ? ' · 사례 수 부족' : '') +
      ' · 직선 근사는 실제 경로보다 발견율이 4–9%p 낮게 나옴';
  }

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

  // 6월 재생 보고(id 가 L 이 아님)는 오늘 지구본 위에 그려지므로 '지난 기록'임을 띠로 밝힌다
  function replayBand(rep) {
    if (!rep || /^[LC]/.test(rep.id || '')) return null;   // L 실시간 보고 · C 실시간 충돌 위험
    var at = rep.at ? String(rep.at).replace('T', ' ').replace(/Z$/, '') + ' UTC · ' : '';
    return '6월 기록 재생 · ' + at + '지금 떠 있는 배 아님';
  }

  function drawReport(rep, rid) {
    var E = root.EvidenceMap;
    if (!E) return;
    var draws = reportDraws(rep, rid);
    E.clear();
    draws.forEach(E.draw);
    var band = draws.length ? replayBand(rep) : null;
    if (band) { E.band(band); E.dimLive(true); }   // 지난 기록을 볼 땐 지금 배를 흐리게 — clear() 가 되돌린다
    if (draws.length) E.fit();
  }
  var _drawReport = drawReport;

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
    var body = document.createElement('div'); body.className = 'feed-body'; body.textContent = rep.kind === 'collision' ? collisionLine(rep) : rep.summary;
    c.appendChild(meta); c.appendChild(title); c.appendChild(body);
    if (rep.kind === 'collision') {
      var cv = document.createElement('div');
      cv.className = 'watch-verdict watch-verdict-' + ({ '위험': 'high', '정상 작업': 'low' }[rep.verdict] || 'unknown');
      var cb = document.createElement('b'); cb.textContent = verdictLabel(rep);
      cv.appendChild(cb);
      if (rep.collapsed) cv.appendChild(document.createTextNode(' · 접힘(' + rep.collapsed + ')'));
      c.appendChild(cv);
    }
    var v = verdict(rep.answer && rep.answer.text);
    if (v) {
      var vd = document.createElement('div'); vd.className = 'watch-verdict watch-verdict-' + v.level;
      var vl = document.createElement('b'); vl.textContent = v.label;
      vd.appendChild(vl); vd.appendChild(document.createTextNode(' — ' + v.reason));
      c.appendChild(vd);
    }
    var sl = searchLine(rep);
    if (sl) {
      var sd = document.createElement('div'); sd.className = 'watch-search'; sd.textContent = sl;
      if (rep.search && rep.search.methods && Object.keys(rep.search.methods).length) {   // 자취가 있으면 눌러서 장면 재생
        sd.dataset.act = 'search'; sd.setAttribute('role', 'button'); sd.tabIndex = 0; sd.classList.add('watch-search-open');
      }
      c.appendChild(sd);
    }
    if (Array.isArray(rep.facts) && rep.facts.length) {   // 코드가 계산한 사실 — AI 문장과 별개
      var ul = document.createElement('ul'); ul.className = 'watch-facts';
      rep.facts.forEach(function (f) { var li = document.createElement('li'); li.textContent = f; ul.appendChild(li); });
      c.appendChild(ul);
    }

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
      if (/^[LC]/.test(rep.id) && (rep.status === 'confirmed' || rep.status === 'dismissed')) {   // 실시간만 — 잘못 누른 판단
        var u = document.createElement('button'); u.type = 'button'; u.className = 'watch-btn watch-undo';
        u.dataset.act = 'undo'; u.textContent = '되돌리기';
        s.appendChild(u);
      }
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
    var sum = $('watchSearchSum'), sumText = searchSummary(s.search_counts);
    if (sum) { sum.textContent = sumText || ''; sum.hidden = !sumText; }

    var col = live && s.collision ? s.collision : null;
    var nOpen = s.open.length + (col ? col.open.filter(function (r) { return r.status === 'open'; }).length : 0);
    var badge = $('watchBadge');
    if (badge) { badge.textContent = nOpen; badge.style.display = nOpen ? '' : 'none'; }

    var list = $('watchList');
    var cards = s.open.concat(s.closed);
    // 열려 있는 '조사 결과' 접힘 상태는 다시 그려도 유지
    var openIds = {};
    list.querySelectorAll('.watch-card').forEach(function (c) { var d = c.querySelector('details'); if (d && d.open) openIds[c.dataset.id] = 1; });
    var grp = list.querySelector('.watch-collapsed');
    var grpOpen = grp && grp.open;
    list.innerHTML = '';
    if (col) {   // 충돌 위험 묶음 — 실시간 보고 위에 따로
      var hd = document.createElement('div'); hd.className = 'watch-foot watch-col-head'; hd.textContent = budgetLine(col);
      list.appendChild(hd);
      col.open.forEach(function (rep) {   // 서버가 위험 순(같은 등급은 최신 먼저)으로 준다
        var cc = _card(rep), dd = cc.querySelector('details');
        if (dd && openIds[rep.id]) dd.open = true;
        list.appendChild(cc);
      });
      var cs = collapsedSummary(col);
      if (cs) {
        var g = document.createElement('details'); g.className = 'watch-collapsed'; g.open = !!grpOpen;
        var gs = document.createElement('summary'); gs.textContent = cs; g.appendChild(gs);
        col.collapsed.forEach(function (rep) { g.appendChild(_card(rep)); });
        list.appendChild(g);
      }
    }
    if (!cards.length && col && (col.open.length || col.collapsed.length)) return;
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
    var col = (_last && _last.collision) || { open: [], collapsed: [] };
    return _last && _last.open.concat(_last.closed, col.open, col.collapsed).filter(function (r) { return r.id === id; })[0];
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
    $('watchList').addEventListener('keydown', function (e) {   // 수색 재현 줄(role=button) — Enter·Space
      var sr = e.target.closest('[data-act="search"]');
      if (!sr || (e.key !== 'Enter' && e.key !== ' ')) return;
      e.preventDefault(); sr.click();
    });
    $('watchList').addEventListener('click', function (e) {
      var card = e.target.closest('.watch-card');
      var rep = card && _find(card.dataset.id);
      if (!rep) return;
      var chip = e.target.closest('.chat-ev');
      if (chip) { _drawReport(rep, chip.getAttribute('data-rid')); if (root.EvidenceMap) root.EvidenceMap.focus(chip.getAttribute('data-rid')); return; }
      if (e.target.closest('[data-act="search"]')) { if (root.SearchReplay) root.SearchReplay.open(rep); return; }
      if (root.SearchReplay) root.SearchReplay.close();   // 다른 카드·버튼을 누르면 재생 중인 장면을 접는다(옛 장면이 덧그려지지 않게)
      var btn = e.target.closest('.watch-btn');
      if (!btn) { if (!e.target.closest('summary')) _drawReport(rep); return; }
      if (btn.dataset.act === 'more') { if (root.ChatUI) root.ChatUI.investigate(rep); _drawReport(rep); return; }   // 챗을 먼저 열어야 fit 이 그 몫을 비운다
      btn.disabled = true;
      _post('/reports/' + encodeURIComponent(rep.id) + '/decision', { decision: btn.dataset.act }).then(render);
    });
    _timer = setInterval(function () { if (_visible()) refresh(); }, 2500);
    document.querySelector('.rail-icon[data-panel="watch"]').addEventListener('click', function () { setTimeout(refresh, 50); });
  }

  var api = { statsLine: statsLine, clockText: clockText, headLine: headLine, liveLines: liveLines, statusLabel: statusLabel, verdict: verdict, reportDraws: reportDraws,
    searchLine: searchLine, searchSummary: searchSummary, replayBand: replayBand, drawReport: drawReport,
    collisionLine: collisionLine, verdictLabel: verdictLabel, collapsedSummary: collapsedSummary, budgetLine: budgetLine,
    init: init, refresh: refresh };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.WatchPanel = api;
    document.addEventListener('DOMContentLoaded', init);
  }
})(typeof window !== 'undefined' ? window : this);
