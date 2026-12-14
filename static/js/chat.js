// ── Maritime OSINT Sentry — Chat UI ──
// Floating bubble + panel chat interface for AI assistant.
// Communicates with POST /api/v1/chat and dispatches EventBus commands.

var ChatUI = (function () {
    var _bubble = null;
    var _panel = null;
    var _closeBtn = null;
    var _messages = null;
    var _input = null;
    var _sendBtn = null;
    var _isOpen = false;
    var _history = [];
    var _typing = null;

    var WELCOME_TEXT = '실제 AIS 기록을 도구로 조사해 답하고, 주장마다 근거 칩을 답니다. 칩을 누르면 지도에서 그 근거를 봅니다.';
    var SUGGESTIONS = [
        '2026년 6월 16일 부산 앞바다에서 AIS 끊기고 움직인 배 있어?',
        '6월 15일부터 18일까지 부산 앞바다에서 조우한 배들 보여줘',
        '지금 인천 앞바다에 있는 유조선 알려줘'
    ];

    // 챗 너비: 오른쪽 손잡이 끌기·←/→·두 번 누르면 기본값. 고른 값은 localStorage 에.
    var CHAT_W_DEFAULT = 420, CHAT_W_MIN = 360, CHAT_W_KEY = 'chatWidth';
    function setWidth(w) {
        var max = Math.max(CHAT_W_MIN, Math.round(window.innerWidth * 0.45));
        w = Math.round(Math.min(max, Math.max(CHAT_W_MIN, w)));
        _panel.style.setProperty('--chat-w', w + 'px');
        return w;
    }
    function initResize() {
        var h = _panel.querySelector('.chat-resize');
        if (!h) return;
        var saved = parseInt(localStorage.getItem(CHAT_W_KEY), 10);
        var w = setWidth(saved || CHAT_W_DEFAULT);
        var save = function (nw) { w = setWidth(nw); localStorage.setItem(CHAT_W_KEY, w); };
        h.addEventListener('pointerdown', function (e) {
            e.preventDefault();
            h.setPointerCapture(e.pointerId);
            var x0 = e.clientX, w0 = w;
            h.classList.add('dragging'); _panel.classList.add('resizing');
            var move = function (ev) { w = setWidth(w0 + ev.clientX - x0); };
            var up = function () {
                h.removeEventListener('pointermove', move); h.removeEventListener('pointerup', up);
                h.classList.remove('dragging'); _panel.classList.remove('resizing');
                save(w);
            };
            h.addEventListener('pointermove', move); h.addEventListener('pointerup', up);
        });
        h.addEventListener('dblclick', function () { save(CHAT_W_DEFAULT); });
        h.addEventListener('keydown', function (e) {
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                e.preventDefault();
                save(w + (e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 80 : 20));
            }
        });
        window.addEventListener('resize', function () { w = setWidth(w); });
    }

    function init() {
        _bubble = document.getElementById('chat-bubble');
        _panel = document.getElementById('chat-panel');
        _closeBtn = document.getElementById('chat-close-btn');
        _messages = document.getElementById('chat-messages');
        _input = document.getElementById('chat-input');
        _sendBtn = document.getElementById('chat-send-btn');

        if (!_bubble || !_panel || !_messages || !_input || !_sendBtn) {
            console.warn('[ChatUI] Required DOM elements not found.');
            return;
        }

        _bubble.addEventListener('click', open);
        initResize();
        if (_closeBtn) _closeBtn.addEventListener('click', close);

        _sendBtn.addEventListener('click', function () { send(); });

        _input.addEventListener('keydown', function (e) {
            if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                send();
            }
        });

        _renderWelcome();
    }

    function _renderWelcome() {
        if (_messages.children.length) return;

        var hello = document.createElement('div');
        hello.className = 'chat-msg chat-msg-assistant chat-msg-welcome';
        hello.textContent = WELCOME_TEXT;
        _messages.appendChild(hello);

        var chips = document.createElement('div');
        chips.className = 'chat-suggestions';
        SUGGESTIONS.forEach(function (q) {
            var btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'chat-suggestion-btn';
            btn.textContent = q;
            btn.addEventListener('click', function () {
                _input.value = q;
                send();
            });
            chips.appendChild(btn);
        });
        _messages.appendChild(chips);
    }

    function open() {
        _isOpen = true;
        _panel.classList.add('chat-panel-open');
        _bubble.classList.add('chat-bubble-hidden');
        _input.focus();
    }

    function close() {
        _isOpen = false;
        _panel.classList.remove('chat-panel-open');
        _bubble.classList.remove('chat-bubble-hidden');
    }

    function toggle() {
        if (_isOpen) close();
        else open();
    }

    function send() {
        var text = _input.value.trim();
        if (!text) return;

        var chips = _messages.querySelector('.chat-suggestions');
        if (chips) chips.parentNode.removeChild(chips);

        _input.value = '';
        _appendMessage('user', text);
        _history.push({ role: 'user', content: text });

        _showTyping();
        _sendBtn.disabled = true;
        _input.disabled = true;

        // Build a snapshot of current frontend state so the LLM knows what
        // "this ship" / "현재 선박" actually refers to.
        var context = {};
        if (window.RollViewer && window.RollViewer.isActive && window.RollViewer.isActive()) {
            var rvMmsi = window.RollViewer.getCurrentMmsi && window.RollViewer.getCurrentMmsi();
            if (rvMmsi && window.shipDataMap && window.shipDataMap[rvMmsi]) {
                var rvShip = window.shipDataMap[rvMmsi];
                context.roll_viewer = {
                    mmsi: rvMmsi,
                    name: rvShip.name || 'UNKNOWN',
                    type: rvShip.type || 'unknown',
                    is_capsizing: !!(window.RollViewer.isCapsizing && window.RollViewer.isCapsizing()),
                    is_turning: !!(window.RollViewer.isTurnActive && window.RollViewer.isTurnActive())
                };
            }
        }
        // 횡요각 화면이 닫혀 있으면 직전에 본 배 — 에이전트가 '전복시켜 봐'에 그 배를 다시 연다
        if (!context.roll_viewer && window.RollViewer && window.RollViewer.getLastMmsi) {
            var lastM = window.RollViewer.getLastMmsi();
            var lastS = lastM && window.shipDataMap && window.shipDataMap[lastM];
            if (lastS) context.last_roll_ship = { mmsi: lastM, name: lastS.name || 'UNKNOWN', type: lastS.type || 'unknown' };
        }
        // 글로브에서 선박 정보 패널이 열려 있을 때만 그 배를 전달 (닫으면 안 보냄 — 낡은 선택이 답에 끼지 않게)
        if (window.LayoutManager && LayoutManager.getActivePanel() === 'ship' && window.shipInfoMmsi) {
            var sel = window.shipDataMap && window.shipDataMap[window.shipInfoMmsi];
            if (sel) context.selected_ship = { mmsi: sel.mmsi, name: sel.name || 'UNKNOWN', type: sel.type || 'unknown' };
        }
        // 항로 화면 상태 (열려 있으면 출발/도착/크기를 LLM에 전달)
        if (window.RouteViewer && window.RouteViewer.getState) {
            var rs = window.RouteViewer.getState();
            if (rs && rs.active) context.route = rs;
        }
        // 사고 위험구역 오버레이 on/off
        if (typeof window.isHazardZonesActive === 'function') {
            context.hazard_zones_active = !!window.isHazardZonesActive();
        }
        // 감시 보고 '더 조사' — 해제할 때까지 재생 시각 기준(서버가 미래·실시간 기록을 막는다)
        if (_watchReport) context.watch_report = _watchReport;

        fetch('/api/v1/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ message: text, history: _history.slice(-10), context: context })
        })
        .then(function (res) {
            if (!res.ok) throw new Error('HTTP ' + res.status);
            return res.json();
        })
        .then(function (data) {
            _hideTyping();
            // Multi-step turns return an execution plan — surface it as a checklist
            // above the answer so the agent's reasoning is visible.
            if (data && data.plan && Array.isArray(data.plan.steps) && data.plan.steps.length) {
                _renderPlan(data.plan);
            }
            if (data && Array.isArray(data.steps) && data.steps.length) {
                _renderSteps(data.steps, data.stats);
            }
            var reply = (data && data.text) ? data.text : '응답을 받지 못했습니다.';
            _appendMessage('assistant', reply, data && data.evidence);
            var note = window.ChatEvidence && data && window.ChatEvidence.ungroundedNote(data.ungrounded);
            if (note) {
                var n = document.createElement('div');
                n.className = 'chat-ungrounded-note';
                n.textContent = note;
                _messages.appendChild(n);
            }
            _history.push({ role: 'assistant', content: reply });
            if (data && Array.isArray(data.cards)) {
                data.cards.forEach(_renderCard);
            }

            if (window.EvidenceMap) window.EvidenceMap.clear();   // 이전 답의 근거 그림은 지운다
            if (data && Array.isArray(data.actions)) {
                data.actions.forEach(function (action) {
                    _dispatchAction(action);
                });
                var flies = data.actions.some(function (a) { return a && a.action === 'fly_to'; });
                var draws = data.actions.some(function (a) { return a && a.action === 'draw_evidence'; });
                if (window.EvidenceMap && draws && !flies) window.EvidenceMap.fit();
            }
        })
        .catch(function (err) {
            _hideTyping();
            _appendMessage('assistant', '오류가 발생했습니다. 다시 시도해주세요.');
            console.error('[ChatUI] fetch error:', err);
        })
        .finally(function () {
            _sendBtn.disabled = false;
            _input.disabled = false;
            _input.focus();
        });
    }

    // ── Frontend action registry ──
    // Each agent tool result carries an "action"; one handler per action below.
    // Adding a new tool = one entry here (+ its backend @tool) — no growing if/else.

    function _rollViewerActive() {
        return !!(window.RollViewer && window.RollViewer.isActive && window.RollViewer.isActive());
    }

    // 횡요각 화면이 열려 있으면 바로, 같은 응답에서 막 연 참이면 열릴 때까지(최대 10초) 기다렸다가 실행.
    // 다른 전용 화면(항로)에서 넘어오면 준비까지 3초 넘게 걸린다(2026-12-14 실측 3.3초).
    var _rollOpenedAt = 0;
    function _withRollScreen(fn, closedMsg) {
        if (_rollViewerActive()) return fn();
        if (Date.now() - _rollOpenedAt > 10000) return _appendMessage('assistant', closedMsg);
        setTimeout(function () { _withRollScreen(fn, closedMsg); }, 250);
    }

    // Run fn now if the route screen is open; otherwise open it first and run
    // once the panel/map has finished building.
    function _withRouteScreen(fn) {
        var open = window.RouteViewer && window.RouteViewer.getState && window.RouteViewer.getState().active;
        if (!open && window.LayoutManager) {
            window.LayoutManager.handleIconClick('route-inference', 'dedicated-screen');
            setTimeout(fn, 650);   // 패널 빌드 + 지도 초기화 대기
        } else {
            fn();
        }
    }

    var ACTION_HANDLERS = {
        fly_to: function (a) {
            EventBus.emit('command:flyTo', { lat: a.lat, lon: a.lon });
        },
        draw_evidence: function (a) {
            if (window.EvidenceMap) window.EvidenceMap.draw(a);
        },
        filter_ships: function (a) {
            EventBus.emit('command:filter', { shipType: a.ship_type || a.types });
        },
        set_roll_scenario: function (a) {
            _withRollScreen(function () {
                if (a.clear) {
                    window.RollViewer.clearScenarioOverride();
                } else if (a.params) {
                    window.RollViewer.setScenarioOverride(a.params);
                }
            }, '횡요각 화면이 열려있지 않아 시나리오를 적용하지 못했습니다. 선박을 클릭하고 횡요각 화면을 먼저 열어주세요.');
        },
        set_turn_scenario: function (a) {
            _withRollScreen(function () {
                window.RollViewer.setTurnScenario(a.active, a.direction || 0);
            }, '횡요각 화면이 열려있지 않아 선회 시나리오를 시작할 수 없습니다. 선박을 클릭하고 횡요각 화면을 먼저 열어주세요.');
        },
        open_roll_viewer: function (a) {
            // Open the roll-viewer dedicated screen for the given MMSI.
            // Mirrors what clicking the model card does in the UI.
            if (!a.mmsi) return;
            _rollOpenedAt = Date.now();
            if (_rollViewerActive()
                && window.RollViewer.getCurrentMmsi && window.RollViewer.getCurrentMmsi() === a.mmsi) {
                return;  // already open for this ship
            }
            if (window.ModelRegistry && window.LayoutManager) {
                var rollModel = window.ModelRegistry.get && window.ModelRegistry.get('roll-prediction');
                if (rollModel) {
                    rollModel._selectedMmsi = a.mmsi;
                    window.LayoutManager.handleIconClick('roll-prediction', 'dedicated-screen');
                }
            }
        },
        set_roll_camera: function (a) {
            _withRollScreen(function () {
                if (window.RollViewer.setCameraView) window.RollViewer.setCameraView(a.view);
            }, '횡요각 화면이 열려있지 않아 카메라 시점을 바꿀 수 없습니다. 선박을 클릭하고 횡요각 화면을 먼저 열어주세요.');
        },
        trigger_capsize: function (a) {
            _withRollScreen(function () {
                if (a.clear) {
                    window.RollViewer.clearCapsize();
                } else {
                    window.RollViewer.triggerCapsize(a.direction || 0, a.delay_seconds || 0);
                }
            }, '횡요각 화면이 열려있지 않아 전복 시뮬레이션을 시작할 수 없습니다. 선박을 클릭하고 횡요각 화면을 먼저 열어주세요.');
        },
        return_to_globe: function () {
            if (window.LayoutManager && typeof window.LayoutManager.closeDedicatedPanel === 'function') {
                window.LayoutManager.closeDedicatedPanel();
            }
        },
        open_route_screen: function () {
            if (window.LayoutManager) window.LayoutManager.handleIconClick('route-inference', 'dedicated-screen');
        },
        plan_route: function (a) {
            _withRouteScreen(function () {
                if (window.RouteViewer && window.RouteViewer.planRoute) {
                    window.RouteViewer.planRoute({
                        fromLat: a.fromLat, fromLng: a.fromLng, fromName: a.fromName,
                        toLat: a.toLat, toLng: a.toLng, toName: a.toName,
                        sizeClass: a.sizeClass
                    });
                }
            });
        },
        set_route_size_class: function (a) {
            if (window.RouteViewer && window.RouteViewer.setSizeClass) {
                window.RouteViewer.setSizeClass(a.size_class);
            }
        },
        set_route_playback: function (a) {
            _withRouteScreen(function () {
                if (window.RouteViewer && window.RouteViewer.setPlayback) {
                    window.RouteViewer.setPlayback({ play: a.play, rate: a.rate });
                }
            });
        },
        toggle_hazard_zones: function (a) {
            // 사고 위험구역은 라이브 지도 오버레이 — 전용 화면이 열려 있으면 먼저 닫는다.
            if (window.LayoutManager && typeof window.LayoutManager.closeDedicatedPanel === 'function') {
                window.LayoutManager.closeDedicatedPanel();
            }
            if (a.on) {
                if (typeof window.activateHazardZones === 'function') window.activateHazardZones();
            } else {
                if (typeof window.deactivateHazardZones === 'function') window.deactivateHazardZones();
            }
        }
    };

    function _dispatchAction(action) {
        if (!action || !action.action) return;
        var handler = ACTION_HANDLERS[action.action];
        if (handler) handler(action);
    }

    // Friendly Korean labels for tools, used only when a step has no `why`.
    var TOOL_LABELS = {
        open_route_screen: '항로 화면 열기',
        plan_route: '항로 추론',
        set_route_size_class: '선박 등급 변경',
        get_hazard_summary: '사고 위험 요약',
        toggle_hazard_zones: '위험구역 표시',
        get_ships: '선박 조회',
        get_collision_risks: '충돌 위험 조회',
        get_area_status: '해역 현황',
        fly_to: '지도 이동',
        filter_ships: '선박 필터',
        get_ship_detail: '선박 상세',
        set_roll_scenario: '횡요각 시나리오',
        set_turn_scenario: '선회 시나리오',
        open_roll_viewer: '횡요각 화면 열기',
        trigger_capsize: '전복 시뮬레이션',
        return_to_globe: '지구본 복귀'
    };

    function _stepLabel(step) {
        if (step.why && step.why.trim()) return step.why.trim();
        return TOOL_LABELS[step.tool] || step.tool;
    }

    // Render the agent's executed plan as a checklist card. Steps tick in with a
    // calm staggered reveal (CSS-driven) so it reads as sequential execution.
    function _renderPlan(plan) {
        var card = document.createElement('div');
        card.className = 'chat-plan';

        var head = document.createElement('div');
        head.className = 'chat-plan-head';
        var label = document.createElement('span');
        label.className = 'chat-plan-label';
        label.textContent = '실행 계획';
        head.appendChild(label);
        if (plan.goal) {
            var goal = document.createElement('span');
            goal.className = 'chat-plan-goal';
            goal.textContent = plan.goal;
            head.appendChild(goal);
        }
        card.appendChild(head);

        var ol = document.createElement('ol');
        ol.className = 'chat-plan-steps';
        plan.steps.forEach(function (step, i) {
            var li = document.createElement('li');
            li.className = 'chat-plan-step';
            li.style.animationDelay = (i * 0.12) + 's';
            var check = document.createElement('span');
            check.className = 'chat-plan-check';
            check.textContent = '✓';
            var txt = document.createElement('span');
            txt.className = 'chat-plan-text';
            txt.textContent = _stepLabel(step);
            li.appendChild(check);
            li.appendChild(txt);
            ol.appendChild(li);
        });
        card.appendChild(ol);

        _messages.appendChild(card);
        _messages.scrollTop = _messages.scrollHeight;
    }

    function _appendMessage(role, text, evidence) {
        var el = document.createElement('div');
        el.className = 'chat-msg chat-msg-' + role;
        if (role === 'assistant' && window.marked) {
            var html = window.marked.parse(window.ChatEvidence ? window.ChatEvidence.safeSource(text) : String(text || '').replace(/</g, '&lt;'));
            el.innerHTML = window.ChatEvidence ? window.ChatEvidence.chipify(window.ChatEvidence.sanitize(html), evidence)
                                               : html.replace(/<img\b[^>]*>/gi, '').replace(/<a\b[^>]*>/gi, '<a>');
            // 근거 칩 → 그 도구 결과의 위치로 지도 이동
            el.addEventListener('click', function (e) {
                var b = e.target.closest && e.target.closest('.chat-ev');
                var rid = b && b.getAttribute('data-rid');
                if (rid && window.EvidenceMap && window.EvidenceMap.focus(rid)) return;   // 그려 둔 근거가 있으면 강조
                var loc = rid && evidence && evidence[rid];
                if (loc) _dispatchAction({ action: 'fly_to', lat: loc.lat, lon: loc.lon, label: loc.label });
            });
        } else {
            el.textContent = text;
        }
        _messages.appendChild(el);
        _messages.scrollTop = _messages.scrollHeight;
    }

    // 분석 에이전트가 쓴 도구 — 접힌 한 줄("도구 4회 · 38.1초"), 펼치면 단계별
    function _renderSteps(steps, stats) {
        var d = document.createElement('details');
        d.className = 'chat-steps';
        var sum = document.createElement('summary');
        sum.textContent = window.ChatEvidence ? window.ChatEvidence.stepsSummary(steps, stats) : steps.length + ' steps';
        d.appendChild(sum);
        var ol = document.createElement('ol');
        steps.forEach(function (st) {
            var li = document.createElement('li');
            li.className = st.ok ? '' : 'chat-step-fail';
            li.textContent = (st.rid ? st.rid + ' ' : '') + st.tool + (st.ok ? '' : ' — 실패') + ' · ' + (st.ms / 1000).toFixed(1) + '초';
            ol.appendChild(li);
        });
        d.appendChild(ol);
        _messages.appendChild(d);
    }

    // 요청 카드 — 에이전트는 올리기만, 보내는 건 사람이 누를 때(UniTower 확인 수색)
    function _renderCard(card) {
        if (!card || card.kind !== 'unitower_cue') return;
        var box = document.createElement('div');
        box.className = 'chat-card';
        var t = document.createElement('div');
        t.className = 'chat-card-title';
        t.textContent = '요청 · ' + card.title;
        box.appendChild(t);
        if (card.reason) {
            var r = document.createElement('div');
            r.className = 'chat-card-reason';
            r.textContent = card.reason;
            box.appendChild(r);
        }
        var row = document.createElement('div');
        row.className = 'chat-card-actions';
        var send = document.createElement('button');
        send.type = 'button';
        send.className = 'chat-card-send';
        send.textContent = '보내기';
        var skip = document.createElement('button');
        skip.type = 'button';
        skip.className = 'chat-card-skip';
        skip.textContent = '무시';
        var note = document.createElement('div');
        note.className = 'chat-card-note';
        send.addEventListener('click', function () {
            send.disabled = skip.disabled = true;
            note.textContent = '보내는 중…';
            fetch('/api/v1/ships/dark/cue', { method: 'POST', headers: { 'Content-Type': 'application/json' },
                                              body: JSON.stringify(card.cue) })
                .then(function (res) { return res.json().then(function (b) { return { ok: res.ok, b: b }; }); })
                .then(function (x) { note.textContent = x.ok ? 'UniTower 에 보냈습니다 — 출발은 UniTower 운용자가 승인' : '보내지 못함: ' + (x.b.detail || ''); if (!x.ok) send.disabled = skip.disabled = false; })
                .catch(function () { note.textContent = '보내지 못함 — 연결 오류'; send.disabled = skip.disabled = false; });
        });
        skip.addEventListener('click', function () { box.classList.add('is-dismissed'); note.textContent = '무시함'; send.disabled = skip.disabled = true; });
        row.appendChild(send);
        row.appendChild(skip);
        box.appendChild(row);
        box.appendChild(note);
        _messages.appendChild(box);
        _messages.scrollTop = _messages.scrollHeight;
    }

    function _showTyping() {
        if (_typing) return;
        _typing = document.createElement('div');
        _typing.className = 'chat-msg chat-msg-typing';
        _typing.textContent = '도구로 조사하는 중…';
        _messages.appendChild(_typing);
        _messages.scrollTop = _messages.scrollHeight;
    }

    function _hideTyping() {
        if (_typing && _typing.parentNode) {
            _typing.parentNode.removeChild(_typing);
        }
        _typing = null;
    }

    // ── 감시 보고 이어 조사 (watch-panel.js) ──
    var _watchReport = null;
    function _renderReplayNote() {
        var body = _panel && _panel.querySelector('.chat-panel-body');
        if (!body) return;
        var n = body.querySelector('.chat-replay-note');
        if (!_watchReport) { if (n) n.remove(); return; }
        if (!n) {
            n = document.createElement('div');
            n.className = 'chat-replay-note';
            body.insertBefore(n, body.firstChild);
        }
        n.innerHTML = '';
        var t = document.createElement('span');
        t.textContent = '재생 보고 조사 · ' + String(_watchReport.replay_now).slice(0, 16).replace('T', ' ') + ' UTC 기준';
        var b = document.createElement('button');
        b.type = 'button';
        b.textContent = '해제';
        b.setAttribute('aria-label', '재생 기준 해제하고 실시간으로 묻기');
        b.addEventListener('click', function () { _watchReport = null; _renderReplayNote(); });
        n.appendChild(t); n.appendChild(b);
    }
    function investigate(report) {
        if (!report) return;
        _watchReport = { id: report.id, replay_now: report.replay_now, title: report.title, summary: report.summary };
        _history = [];   // 앞선 실시간 대화(현재 위치 등)가 재생 조사 프롬프트에 섞이지 않게 새로 시작
        open();
        _renderReplayNote();
        _input.value = '이 보고 더 조사해줘: ' + report.title + ' (' + report.summary + ')';
        _input.focus();
    }

    return {
        init: init,
        investigate: investigate,
        open: open,
        close: close,
        toggle: toggle,
        send: send
    };
})();

document.addEventListener('DOMContentLoaded', function () {
    ChatUI.init();
});
