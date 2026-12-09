// ── Maritime OSINT Sentry — Dark Ship (AIS 고스트 추적) ──
// 신호두절 30분+ 선박: 마지막 위치에 고스트, 예측 위치(마지막 침로·속력 직진)에 80% 반경 원(실측), 둘을 점선으로.
// 반경은 UniTower learn/ 진로 예측 실측값(이전엔 최고 속력 × 시간이라 과하게 넓었다, 2026-11-16).
// hazard-zones와 달리 모드 전환 없이 지금 보고 있는 2D/3D 지도 위에 그대로 오버레이된다.

var _darkShipsActive = false;
var _darkShipsCache = [];              // 최신 폴링 결과 (mmsi 조회용)
var _darkShipCesiumDataSource = null;
var _darkShipLeafletLayer = null;

var DARK_SHIP_POLL_MS = 30000;
var DARK_SHIP_COLOR = '#9b8ce0';       // 중립 보라 — 위험도(빨강/주황) 팔레트와 분리
// UniTower(무인체 수색, 부산 SITL) 작전 해역 — 이 안의 다크쉽만 수색을 요청할 수 있다
var UNITOWER_BASE = { lat: 35.08, lng: 129.10, reach_km: 30 };
var DARK_TYPE_LABEL = { cargo: '화물선', tanker: '유조선', military_vessel: '군함' };

function _nmToMeters(nm) {
    return nm * 1852;
}

function activateDarkShips() {
    if (_darkShipsActive) return;
    _darkShipsActive = true;
    _renderDarkShipEntities(_darkShipsCache); _renderDarkShipList(_darkShipsCache);   // 감시가 이미 받아 둔 것부터
    _fetchAndRenderDarkShips();
}
window.activateDarkShips = activateDarkShips;

function deactivateDarkShips() {
    _darkShipsActive = false;   // 감시(배지·알람)는 탭과 상관없이 계속 — 지도·목록만 걷는다
    _clearDarkShipEntities();
    var panel = document.getElementById('darkShipPanel');
    if (panel) panel.remove();
}
window.deactivateDarkShips = deactivateDarkShips;

function isDarkShipsActive() {
    return _darkShipsActive;
}
window.isDarkShipsActive = isDarkShipsActive;

function getDarkShipEntry(mmsi) {
    for (var i = 0; i < _darkShipsCache.length; i++) {
        if (_darkShipsCache[i].mmsi == mmsi) return _darkShipsCache[i];
    }
    return null;
}
window.getDarkShipEntry = getDarkShipEntry;

// 과거 재생: DB 의 실제 AIS 끊김 사건(부산·인천)을 30배속으로 — 실시간은 정상 운항이라 다크쉽이 드물다. 화면에 '재생'을 늘 표시
var _darkReplay = null;          // null = 실시간, 아니면 서버가 준 {t, speed, events}
var _darkReplayOn = false;
var _darkReplayTimer = null;

function setDarkReplay(on) {
    _darkReplayOn = on;
    _darkReplay = null;
    _darkSeen = on ? {} : null;   // 재생을 켜면 그 뒤로 나타나는 건 모두 알린다 · 끄면 다시 기준선부터
    _darkShipsCache = [];
    if (_darkReplayTimer) { clearInterval(_darkReplayTimer); _darkReplayTimer = null; }
    if (on) _darkReplayTimer = setInterval(_fetchAndRenderDarkShips, 5000);   // 30배속이라 자주
    _fetchAndRenderDarkShips();
}
window.setDarkReplay = setDarkReplay;

function _fetchAndRenderDarkShips() {
    var replay = _darkReplayOn;
    fetch('/api/v1/ships/dark' + (replay ? '?replay=1' : ''))
        .then(function(resp) { if (!resp.ok) throw new Error(resp.status); return resp.json(); })
        .then(function(data) {
            if (replay !== _darkReplayOn) return;   // 그사이 바뀌었으면 버린다
            _darkReplay = data.replay || null;
            _darkShipsCache = data.dark_ships || [];
            _watchDarkShips(_darkShipsCache);
            if (_darkShipsActive) { _renderDarkShipEntities(_darkShipsCache); _renderDarkShipList(_darkShipsCache); _refreshCueStatus(); }
        })
        .catch(function(err) {
            console.error('[dark-ship] fetch failed:', err);
        });
}

function _darkShipText(d) {
    return d.name + ' — ' + d.minutes_dark + '분 전 신호 소실 · 예측 위치 반경 ' + d.radius_nm + ' nm(80%) · 최대 ' + d.radius_max_nm + ' nm';
}

function _clearDarkShipEntities() {
    if (_darkShipCesiumDataSource && window.viewer) {
        viewer.dataSources.remove(_darkShipCesiumDataSource, true);
        _darkShipCesiumDataSource = null;
    }
    if (_darkShipLeafletLayer && window.leafletMap) {
        leafletMap.removeLayer(_darkShipLeafletLayer);
        _darkShipLeafletLayer = null;
    }
}

function _renderDarkShipEntities(darkShips) {
    _clearDarkShipEntities();
    if (!darkShips.length) return;

    if (typeof currentMapMode !== 'undefined' && currentMapMode === '2d' && window.leafletMap) {
        _renderDarkShipsLeaflet(darkShips);
    } else if (window.viewer) {
        _renderDarkShipsCesium(darkShips);
    }
}

function _renderDarkShipsCesium(darkShips) {
    _darkShipCesiumDataSource = new Cesium.CustomDataSource('DarkShips');
    viewer.dataSources.add(_darkShipCesiumDataSource);

    darkShips.forEach(function(d) {
        _darkShipCesiumDataSource.entities.add({
            id: 'dark_' + d.mmsi,
            position: Cesium.Cartesian3.fromDegrees(d.lng, d.lat),   // 고스트 = 마지막으로 본 자리
            billboard: {
                image: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
                    '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32">' +
                    '<text x="16" y="24" font-size="24" text-anchor="middle" fill="' +
                    DARK_SHIP_COLOR + '">👻</text></svg>'),
                verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
                scale: 1.0
            },
            polyline: {   // 마지막 위치 → 예측 위치
                positions: Cesium.Cartesian3.fromDegreesArray([d.lng, d.lat, d.pred_lng, d.pred_lat]),
                width: 1.5,
                material: new Cesium.PolylineDashMaterialProperty({ color: Cesium.Color.fromCssColorString(DARK_SHIP_COLOR).withAlpha(0.7), dashLength: 8 })
            },
            description: _darkShipText(d)
        });
        _darkShipCesiumDataSource.entities.add({
            id: 'dark_area_' + d.mmsi,
            position: Cesium.Cartesian3.fromDegrees(d.pred_lng, d.pred_lat),   // 원 = 예측 위치 중심, 80% 반경
            ellipse: {
                semiMinorAxis: _nmToMeters(d.radius_nm),
                semiMajorAxis: _nmToMeters(d.radius_nm),
                material: Cesium.Color.fromCssColorString(DARK_SHIP_COLOR).withAlpha(0.15),
                outline: true,
                outlineColor: Cesium.Color.fromCssColorString(DARK_SHIP_COLOR).withAlpha(0.6)
            },
            description: _darkShipText(d)
        });
    });
    if (viewer.scene) viewer.scene.requestRender();
}

function _renderDarkShipsLeaflet(darkShips) {
    var group = L.layerGroup();
    darkShips.forEach(function(d) {
        L.polyline([[d.lat, d.lng], [d.pred_lat, d.pred_lng]], {
            color: DARK_SHIP_COLOR, weight: 1.5, dashArray: '6 6', opacity: 0.8, interactive: false
        }).addTo(group);
        L.circle([d.pred_lat, d.pred_lng], {
            radius: _nmToMeters(d.radius_nm),
            color: DARK_SHIP_COLOR,
            weight: 1.5,
            fillColor: DARK_SHIP_COLOR,
            fillOpacity: 0.12,
            interactive: false
        }).addTo(group);

        L.marker([d.lat, d.lng], {
            icon: L.divIcon({
                className: 'dark-ship-icon',
                html: '<i class="fa-solid fa-ghost" style="color:' + DARK_SHIP_COLOR + ';font-size:18px;"></i>',
                iconSize: [24, 24],
                iconAnchor: [12, 12]
            })
        }).bindPopup(_darkShipText(d)).addTo(group);
    });
    group.addTo(leafletMap);
    _darkShipLeafletLayer = group;
}


// ── 다크쉽 목록 판: 끊긴 지 짧은 순(수색 가치가 큰 순) · 누르면 그 배로 · UniTower 수색 요청 ──
function _kmBetween(a, b) {
    var dy = (a.lat - b.lat) * 111.32, dx = (a.lng - b.lng) * 111.32 * Math.cos(a.lat * Math.PI / 180);
    return Math.hypot(dx, dy);
}

function _darkCueState(d) {
    var km = _kmBetween({ lat: d.pred_lat, lng: d.pred_lng }, UNITOWER_BASE);
    return km <= UNITOWER_BASE.reach_km ? { ok: true } : { ok: false, why: '추측 위치가 UniTower 작전 해역(부산) 밖 · ' + Math.round(km) + ' km' };
}

function _escapeHtml(t) {
    return String(t).replace(/[&<>"']/g, function(c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
}

function _renderDarkShipList(list) {
    var area = document.getElementById('mapArea');
    if (!area) return;
    var el = document.getElementById('darkShipPanel');
    if (!el) {
        el = document.createElement('section');
        el.id = 'darkShipPanel';
        el.className = 'dark-ship-panel';
        el.setAttribute('aria-label', '다크쉽 목록');
        area.appendChild(el);
        el.addEventListener('click', _onDarkPanelClick);
    }
    var rows = list.slice().sort(function(a, b) { return a.minutes_dark - b.minutes_dark; });
    var html = '<header class="dsp-head"><div class="dsp-title"><b>다크쉽 ' + rows.length + '척</b>' +
        '<button class="dsp-replay" data-act="replay" aria-pressed="' + _darkReplayOn + '">' + (_darkReplayOn ? '재생 끄기' : '과거 재생') + '</button></div>' +
        (_darkReplayOn
            ? '<span class="dsp-replay-note">재생 중 · ' + (_darkReplay ? _replayClock(_darkReplay.t) + ' · ' + _darkReplay.speed + '배속 · 과거 끊김 ' + _darkReplay.events + '건' : '불러오는 중…') + '</span>'
            : '<span>AIS 30분 넘게 끊김 · 30초마다 갱신</span>') + '</header>';
    if (!rows.length) {
        html += '<p class="dsp-empty">' + (_darkReplayOn ? '재생 시각에 끊긴 배가 없습니다. 몇 초 뒤 다음 사건이 나옵니다.'
            : '지금은 없습니다. 실시간으로 받던 화물선·유조선·군함이 30분 넘게 끊기면 여기에 나타납니다. 시험해 보려면 <b>과거 재생</b>을 누르세요.') + '</p>';
    } else {
        html += '<ol class="dsp-list">';
        rows.forEach(function(d) {
            var cue = _darkCueState(d);
            html += '<li class="dsp-row" data-mmsi="' + d.mmsi + '">' +
                '<button class="dsp-main" data-act="focus" title="지도에서 보기">' +
                    '<b>' + _escapeHtml(d.name || ('MMSI ' + d.mmsi)) + (_isNewDark(d) ? '<em class="dsp-new">새로</em>' : '') + '</b>' +
                    '<span>' + (DARK_TYPE_LABEL[d.vessel_type] || d.vessel_type) + ' · ' + d.minutes_dark + '분 전 끊김 · 반경 ' + d.radius_nm + ' nm</span>' +
                '</button>' +
                (function() {
                    var sent = _darkCueSent[d.mmsi];
                    if (sent && sent.ok) return '<button class="dsp-cue dsp-sent" disabled>' + _escapeHtml(_cueSentText(sent)) + '</button>';
                    return '<button class="dsp-cue" data-act="cue"' + (cue.ok ? '' : ' disabled') + '>UniTower 수색 요청</button>' +
                        (cue.ok ? '' : '<span class="dsp-why">' + cue.why + '</span>') +
                        (sent && !sent.ok ? '<span class="dsp-why dsp-err">' + _escapeHtml(sent.text) + '</span>' : '');
                })() +
            '</li>';
        });
        html += '</ol>';
    }
    el.innerHTML = html;
}

function _replayClock(t) {
    var k = new Date((t + 9 * 3600) * 1000);   // KST
    var p = function(n) { return String(n).padStart(2, '0'); };
    return (k.getUTCMonth() + 1) + '/' + k.getUTCDate() + ' ' + p(k.getUTCHours()) + ':' + p(k.getUTCMinutes()) + ' KST';
}

function _onDarkPanelClick(e) {
    var btn = e.target.closest('button[data-act]');
    if (!btn) return;
    if (btn.getAttribute('data-act') === 'replay') { setDarkReplay(!_darkReplayOn); _renderDarkShipList(_darkShipsCache); return; }
    var row = btn.closest('.dsp-row');
    var d = row && getDarkShipEntry(row.getAttribute('data-mmsi'));
    if (!d) return;
    if (btn.getAttribute('data-act') === 'focus') _focusDarkShip(d);
    else requestUniTowerSearch(d, btn);
}

function _focusDarkShip(d) {
    var r = _nmToMeters(d.radius_nm) * 1.6;
    if (typeof currentMapMode !== 'undefined' && currentMapMode === '2d' && window.leafletMap) {
        leafletMap.fitBounds(L.latLng(d.pred_lat, d.pred_lng).toBounds(r * 2));
    } else if (window.viewer) {
        viewer.camera.flyTo({ destination: Cesium.Cartesian3.fromDegrees(d.pred_lng, d.pred_lat, Math.max(r * 2.2, 3000)), duration: 1.2 });
    }
}

// UniTower 로 단서 보내기 → UniTower 임무 판의 단서 목록에 올라간다(임무 시작은 UniTower 운용자가). 배마다 결과를 기억해 다시 그려도 유지
var _darkCueSent = {};   // mmsi → 보냄 {ok: true, id, status, pct} · 실패 {ok: false, text}

// UniTower 쪽 진행 상태(GET /api/cues 를 MariTower 가 대신 물어봄). 못 받으면 마지막으로 안 상태를 그대로 둔다
var CUE_STATUS_TEXT = { '대기': '운용자 시작 전', '계획': '수색 계획 중', '수색 중': '수색 중', '발견·인계': '발견 · 인계', '종료': '종료 — 발견 없음' };
function _cueSentText(s) {
    return s.id + ' · ' + (CUE_STATUS_TEXT[s.status] || s.status) + (s.status === '수색 중' ? ' ' + Math.round(s.pct || 0) + '%' : '');
}
function _refreshCueStatus() {
    if (!Object.keys(_darkCueSent).some(function(k) { return _darkCueSent[k].ok; })) return;
    fetch('/api/v1/ships/dark/cue/status')
        .then(function(r) { if (!r.ok) throw new Error(r.status); return r.json(); })
        .then(function(data) {
            var changed = false;
            Object.keys(data.cues || {}).forEach(function(ref) {
                var s = _darkCueSent[ref], u = data.cues[ref];
                if (!s || !s.ok || (s.status === u.status && s.pct === u.coverage_pct)) return;
                _darkCueSent[ref] = { ok: true, id: u.id, status: u.status, pct: u.coverage_pct };
                changed = true;
            });
            if (changed && _darkShipsActive) _renderDarkShipList(_darkShipsCache);
        })
        .catch(function() {});
}

function requestUniTowerSearch(d, btn) {
    btn.disabled = true;
    btn.textContent = '보내는 중…';
    fetch('/api/v1/ships/dark/cue', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mmsi: d.mmsi, name: d.name || '', lat: d.lat, lng: d.lng, sog: d.sog || 0, cog: d.cog || 0, minutes_dark: d.minutes_dark })
    }).then(function(r) {
        return r.json().then(function(b) { return { ok: r.ok, body: b }; });
    }).then(function(res) {
        _darkCueSent[d.mmsi] = res.ok
            ? { ok: true, id: res.body.id, status: '대기', pct: 0 }
            : { ok: false, text: res.body.detail || '보내지 못함' };
    }).catch(function() {
        _darkCueSent[d.mmsi] = { ok: false, text: '보내지 못함 — MariTower 서버 응답 없음' };
    }).then(function() {
        var s = _darkCueSent[d.mmsi];
        btn.textContent = s.ok ? _cueSentText(s) : 'UniTower 수색 요청';
        btn.disabled = s.ok;
        if (!s.ok) btn.insertAdjacentHTML('afterend', '<span class="dsp-why dsp-err">' + _escapeHtml(s.text) + '</span>');
        if (_darkShipsActive) _renderDarkShipList(_darkShipsCache);
    });
}
window.requestUniTowerSearch = requestUniTowerSearch;


// ── 다크쉽 알람: 탭이 꺼져 있어도 30초마다 확인 → 새로 생기면 알람 카드 + 레일 배지 ──
// 페이지를 처음 열 때 이미 있던 것은 알리지 않는다(열자마자 알람이 쏟아지지 않게) — 배지에만 센다.
var _darkSeen = null;            // mmsi → 처음 본 시각(ms)
var DARK_NEW_MS = 5 * 60 * 1000; // 목록의 '새로' 표시 5분
var DARK_ALARM_MS = 15000;

function _isNewDark(d) {
    return _darkSeen && _darkSeen[d.mmsi] && Date.now() - _darkSeen[d.mmsi] < DARK_NEW_MS && _darkSeen[d.mmsi] !== -1;
}

function _watchDarkShips(list) {
    var first = _darkSeen === null;
    if (first) _darkSeen = {};
    var fresh = [];
    list.forEach(function(d) {
        if (_darkSeen[d.mmsi] !== undefined) return;
        _darkSeen[d.mmsi] = first ? -1 : Date.now();   // -1 = 처음 열 때부터 있던 것(새로 아님)
        if (!first) fresh.push(d);
    });
    _updateDarkBadge(list.length, fresh.length > 0);
    if (fresh.length) _showDarkAlarm(fresh);
}

function _updateDarkBadge(n, bumped) {
    var icon = document.querySelector('.rail-icon[data-panel="dark-ship"]');
    if (!icon) return;
    var b = icon.querySelector('.rail-badge');
    if (!b) { b = document.createElement('span'); b.className = 'rail-badge rail-badge-dark'; icon.appendChild(b); }
    b.style.display = n ? '' : 'none';
    b.textContent = n;
    if (bumped) { b.classList.remove('pulse'); void b.offsetWidth; b.classList.add('pulse'); }   // 늘었을 때 한 번만 톡
}

function _showDarkAlarm(fresh) {
    var area = document.getElementById('mapArea') || document.body;
    var old = document.getElementById('darkAlarm');
    if (old) old.remove();
    var d = fresh[0], cue = _darkCueState(d), many = fresh.length > 1;
    var el = document.createElement('div');
    el.id = 'darkAlarm';
    el.className = 'dark-alarm';
    el.setAttribute('role', 'alert');
    el.innerHTML =
        '<i class="fa-solid fa-ghost dark-alarm-icon" aria-hidden="true"></i>' +
        '<div class="dark-alarm-body">' +
            '<b>다크쉽 감지' + (many ? ' · ' + fresh.length + '척' : '') + (_darkReplayOn ? ' <em class="dsp-new">재생</em>' : '') + '</b>' +
            '<span>' + (many ? fresh.map(function(x) { return _escapeHtml(x.name || ('MMSI ' + x.mmsi)); }).slice(0, 3).join(', ') + (fresh.length > 3 ? ' 외' : '')
                : _escapeHtml(d.name || ('MMSI ' + d.mmsi)) + ' · ' + (DARK_TYPE_LABEL[d.vessel_type] || d.vessel_type)) +
            '</span>' +
            '<span>AIS 30분 넘게 끊김' + (many ? '' : ' · 예측 반경 ' + d.radius_nm + ' nm') + '</span>' +
            '<div class="dark-alarm-actions">' +
                '<button data-act="show">' + (many ? '목록 보기' : '지도에서 보기') + '</button>' +
                (!many && cue.ok ? '<button data-act="cue" class="primary">UniTower 수색 요청</button>' : '') +
            '</div>' +
        '</div>' +
        '<button class="dark-alarm-close" data-act="close" aria-label="닫기">&#x2715;</button>';
    area.appendChild(el);
    requestAnimationFrame(function() { el.classList.add('show'); });
    var timer = setTimeout(close, DARK_ALARM_MS);
    function close() { clearTimeout(timer); el.classList.remove('show'); setTimeout(function() { el.remove(); }, 320); }
    el.addEventListener('click', function(e) {
        var btn = e.target.closest('button[data-act]');
        if (!btn) return;
        var act = btn.getAttribute('data-act');
        if (act === 'show') { _openDarkTab(); if (!many) _focusDarkShip(d); close(); }
        else if (act === 'cue') { _openDarkTab(); requestUniTowerSearch(d, btn); }
        else close();
    });
}

function _openDarkTab() {
    if (_darkShipsActive) return;
    var icon = document.querySelector('.rail-icon[data-panel="dark-ship"]');
    if (icon) icon.click();
}

setInterval(_fetchAndRenderDarkShips, DARK_SHIP_POLL_MS);
setTimeout(_fetchAndRenderDarkShips, 3000);   // 레일 버튼이 만들어진 뒤 첫 확인
