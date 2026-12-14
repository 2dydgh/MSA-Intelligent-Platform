// ── OVERWATCH 4D — Roll Viewer ──
// Three.js 3D roll prediction viewer for maritime vessel visualization.
// Renders ship model with wave animation and live roll angle chart.

var RollViewer = (function () {

    // ── State ──
    var scene = null;
    var camera = null;
    var renderer = null;
    var controls = null;
    var _resizeObserver = null;            // 무대 컨테이너 크기 변화 감지 (하단 시뮬 패널 리플로우 동기화)

    var shipGroup = null;
    var shipGroupPred = null;              // 예측 선박 (실제 선박의 클론)
    var splitView = false;                 // false=고스트 겹쳐보기(기본) · true=좌우 나눠보기
    var _predGhostMats = [];               // 예측 선박 전용(클론된) 머티리얼 — 고스트 처리 대상
    var _predGhostReady = false;
    var _compare = false;                  // 모델 비교(AI 예측 선박 표시) — 기본은 한 척
    var _riskWin = null;                   // RollRisk 판정 창 — 물리 모델 횡요 10 Hz, 최근 90초
    var _riskAccum = 0, _judgeAccum = 0;
    var _riskResetAt = 0;                  // 전복 연출을 끝낸 뒤 배가 다시 설 때(≈2초)까지의 표본은 버린다
    var _realHeading = 0;                  // AIS 선수방위 — '실제 기상으로 되돌리기'가 여기로 복귀
    var _drawerOpen = false;
    var _onKeyDown = null;                 // Esc → 상세 닫기 (dispose 때 해제)
    var waterMesh = null;
    // ── 수중 모드 (카메라가 수면 아래로 내려가면 잠수 뷰로 전환) ──
    var _underwater = false;
    var _underwaterTintEl = null;
    var _savedFog = null;            // 수면 위 fog 복원용 { color, density }
    var SURFACE_Y = 0.4;             // 이 높이보다 카메라가 낮아지면 수중 처리
    var gltfModelCache = {};   // { url: THREE.Group }
    var gltfLoader = null;
    var _shipCredits = null;   // models/ships/credits.json — 출처가 적힌 GLB 만 쓴다(없으면 코드 모형)
    var _modelCredit = null;   // 지금 띄운 GLB 의 출처(코드 모형이면 null)
    var composer = null;
    var _bloomPass = null;
    var _waterRT = null;          // 수면 반사 렌더타깃 — 품질 단계 2 에서 해상도 ½
    // 자동 품질 단계(QualityTiers) — 세션 동안 올라가기만 하므로 배를 바꿔도 유지
    var _qTier = 0, _qSamples = [], _qStart = 0, _qChecks = 0;
    var mainDirLight = null;
    var _fillLight = null;        // module-scoped so the sky-mood switcher can retune them
    var _ambLight = null;
    var _hemiLight = null;        // sky/sea hemisphere fill — form-reading ambient
    var waterNormals = null;
    var _waves = [];               // current Gerstner wave specs (Gerstner.buildWaves)
    var _waterPatched = false;     // true once Water vertex shader has the Gerstner injection

    var animFrameId = null;
    var clockStart = null;

    var currentMmsi = null;
    var lastMmsi = null;   // 화면을 닫아도 남는다 — 채팅이 '직전에 본 배'로 다시 열 때
    // ── LLM scenario override ──
    var _baseWeather = null;       // observed weather snapshot (immutable after load)
    var _baseShipSpeed = null;     // observed shipSpeed snapshot (immutable after load)
    var _scenarioOverride = null;  // { windSpeed?, waveHeight?, wavePeriod?, waveDirection?, timeScale?, shipSpeed? } from LLM
    var _timeScale = 1.0;          // wave-time multiplier (1=realtime)
    var simWaveTime = 0;           // accumulated simulated wave time (separate from elapsed)
    var rollHistory = [];
    var pitchHistory = [];
    // 횡요 트레이스 리본 — 물리 모델(실선) vs 예측(점선) 시간축 비교 + 오차 밴드
    var traceCanvas = null, traceCtx = null;
    var traceBuf = [];             // {t, r, p} 샘플 — 최근 TRACE_WINDOW초
    var traceAccum = 0;            // 샘플링 어큐뮬레이터(초)
    var traceYMax = 5;             // 대칭 y-스케일(°) — 5° 배수로 자동 조정
    var traceCollapsed = true;     // 상세 서랍이 닫혀 있으면 그리지 않는다(표본은 계속 쌓음)
    var traceCol = null;           // CSS 토큰에서 읽은 색 캐시
    var traceRO = null;            // 리본 캔버스 ResizeObserver
    var TRACE_WINDOW = 90;         // 표시 구간(초)
    var TRACE_DT = 0.1;            // 샘플 간격(초) — 90초 × 10Hz = 900pt
    var traceHoverX = null;        // 호버 크로스헤어 x(캔버스 CSS px) — null이면 비활성
    var traceLastNow = 0;          // 마지막 draw 시각 — 호버 시 즉시 재도색용
    var traceTip = null;           // 호버 값 툴팁 DOM

    var weather = null;
    var shipType = 'other';
    var rollParams = null;
    var naturalRollPeriod = null;  // beam/GM-derived ship roll period — drives resonance amplification
    var _sceneScale = 1;           // 배 실제 길이(m) / 30 — 장면은 배를 30 단위로 두고 파도를 이만큼 줄인다(실제 축척)
    var SHIP_SCENE_LEN = 30;       // 정규화한 선체 길이(장면 단위)
    var _hullScale = 1;            // 코드 모형 → 정규화 길이 배율(흘수 오프셋도 같이 키운다)
    var _draftY = 0.8;             // 흘수선 높이(코드 모형 좌표) — 선종별, ShipBuilders.waterlineY
    var sogSignalLost = false;

    var sprayPoints = null;
    var sprayVelocities = [];
    var SPRAY_COUNT = 90;
    var _contactShadow = null;   // 수면 위 옅은 접지 그림자(떠 있지 않고 물에 얹힌 느낌)

    var cameraAnimating = false;
    // 들어오는 연출 중(또는 3D 준비 전)에 고른 시점 — 연출이 기본 시점 대신 여기로 내려앉는다
    var introCamPos = null;
    var cameraAnimStart = 0;
    var CAMERA_ANIM_DURATION = 2.0; // seconds

    // ── Camera preset animation state ──
    var camPresetAnim = null;  // { from: {x,y,z}, to: {x,y,z}, start: elapsed, duration: 1.2 }
    // 카메라 시점 프리셋 — UI 버튼과 AI(setCameraView)가 같은 정의를 공유한다.
    // pos는 선체-로컬(+x=선수, +z=우현); animateCameraToPreset가 heading으로 월드 회전.
    // 기본은 선미 3/4 — 측면(정횡)에선 횡요가 잘 안 보인다.
    var CAM_PRESETS = [
        { id: 'quarter', label: '선미 3/4', pos: { x: -38, y: 13, z: 32 } },
        { id: 'bow', label: '선수', pos: { x: 35, y: 15, z: 0 } },
        { id: 'beam', label: '측면', pos: { x: 0, y: 12, z: 45 } },
        { id: 'top', label: '위', pos: { x: 0, y: 55, z: 1 } }
    ];

    // ── Turning scenario state ──
    var turnScenarioActive = false;
    var turnPhase = 'straight';   // 'straight' | 'entering' | 'turning' | 'exiting'
    var turnElapsed = 0;
    var turnHeading = 0;          // current heading in degrees (delta accumulated during a turn)
    var baseHeading = 0;          // 선수방위(도) — 파향 대비 배 방향. 조우각이 롤 크기를 좌우한다.
    var turnDirection = 1;        // 1 = starboard, -1 = port
    var _turnMaxRudder = 35;      // 최대 타각(도) — 시뮬레이션 패널 슬라이더로 조절
    var shipSpeed = 12;           // knots — set from actual SOG, capped
    var shipWorldPos = { x: 0, z: 0 };  // ship position in world space
    var camFollow = { x: 0, z: 0 };     // smoothed camera target
    var camFollowHeading = 0;              // smoothed camera heading (radians)
    var _camHeadingSynced = false;         // false → 다음 프레임에 camFollowHeading를 현재 침로로 스냅(점프 방지)
    var smoothSpeed = 12;                  // lerp-smoothed current speed
    var smoothRoll = 0;                    // lerp-smoothed roll angle
    var smoothPitch = 0;                   // lerp-smoothed pitch angle
    // ── 부력 관성(heave 스프링-댐퍼) + 6-DOF 미세동요 상태 ──
    var _heavePos = 0, _heaveVel = 0;      // 수면에 즉시 안 붙고 고유주기로 출렁(지연/오버슈트)
    var _yawSmooth = 0;                    // 파도가 유도하는 미세 요(스무딩, rad)
    var predRoll = 0;                       // 예측 roll (원시)
    var predPitch = 0;                      // 예측 pitch (원시)
    // Gerstner 수평(choppy) 변위 — GLSL gerstnerDisplace의 acc.xy 와 동일.
    // 물 입자의 궤도 운동을 CPU에서 재현해 선체 서지/스웨이를 보이는 물결과 동기시킨다.
    function _gerstnerHoriz(waves, px, py, t) {
        var dx = 0, dy = 0;
        if (waves) for (var i = 0; i < waves.length; i++) {
            var w = waves[i];
            if (!(w.A > 0)) continue;
            var s = Math.sin(w.k * (w.dirX * px + w.dirY * py) - w.omega * t) * w.Q * w.A;
            dx += w.dirX * s; dy += w.dirY * s;
        }
        return { x: dx, y: dy };
    }
    var smoothPredRoll = 0;                 // lerp-smoothed 예측 roll
    var smoothPredPitch = 0;               // lerp-smoothed 예측 pitch
    var predRollHistory = [];               // 예측 roll 이력 (실제와 동일 길이 유지)
    var predPitchHistory = [];

    // ── Capsize scenario state ──
    // Real capsized ships often end up *lying on their side* (rolled ~90°,
    // settled to ~100-110°) and float that way for a long time before sinking.
    // We don't go past ~110° because the ship model's origin is near the keel,
    // and rotating past 90° starts pushing the visible bulk underwater.
    // Stage timeline (seconds from trigger):
    //   0  ..3.5  rolling      0° → 90°    (quadratic ease-in past PoNR ~60°)
    //   3.5..6.5  settling     90° → 105°  (slumps a bit further, slight Y rise to expose hull side)
    //   >6.5     floating      105° + gentle wave bob — ship lies visibly on its side
    var _capsize = null;  // { startTime: number|null, direction: 1|-1, sinkY: number }

    // Turning cycle timings (seconds)
    var TURN_TIMING = {
        straight: 8,    // straight ahead
        entering: 4,    // entering turn
        turning: 6,     // max turn
        exiting: 4      // exiting turn
    };
    var TURN_TOTAL = TURN_TIMING.straight + TURN_TIMING.entering + TURN_TIMING.turning + TURN_TIMING.exiting;

    // Turn-induced roll multiplier per ship type (higher = more roll during turns)
    var TURN_ROLL_MULT = {
        cargo: 1.8,
        tanker: 1.5,
        passenger: 1.4,
        fishing: 2.2,
        military: 1.5,
        tug: 1.8,
        other: 1.6
    };

    // ── Roll simulation params per ship type ──
    // amp = max wave-induced roll (degrees), freq = Hz (1/period)
    // Real ships: cargo ~12-16s period, tanker ~14-20s, passenger ~10-14s, fishing ~6-10s
    var ROLL_PARAMS = {
        cargo: { amp: 4, freq: 0.07 },     // ~14s period
        tanker: { amp: 3, freq: 0.06 },     // ~17s period
        passenger: { amp: 2.5, freq: 0.08 }, // ~12s period
        fishing: { amp: 6, freq: 0.12 },    // ~8s period
        military: { amp: 3, freq: 0.09 },   // ~11s period
        tug: { amp: 5, freq: 0.11 },        // ~9s period
        other: { amp: 4, freq: 0.08 }       // ~12s period
    };

    var _resizeHandler = null;

    // 한국 연안 기상 격자(약 30 km 간격, 서버가 10분 캐시) — 세계 격자(15°)는 부산에서 육지 점을 잡아 파고 0 이었다
    var _koreaWx = null, _koreaWxAt = 0;
    function _fetchKoreaWx() {
        if (Date.now() - _koreaWxAt * 1000 < 600000) return;
        fetch('/api/v1/weather/korea-grid').then(function (r) { return r.ok ? r.json() : null; })
            .then(function (d) { if (d && d.cells && d.cells.length) { _koreaWx = d.cells; _koreaWxAt = d.timestamp; } })
            .catch(function () {});
    }
    // ponytail: 페이지 열 때 미리 받아 둔다 — 받기 전에 화면을 열면 그 한 번은 세계 격자 값
    _fetchKoreaWx();

    // ── Find nearest weather grid point from _wxData ──
    function findNearestWeather(lat, lon) {
        var kc = window.RollPhysics && RollPhysics.nearestSeaCell(_koreaWx, lat, lon);
        if (kc) {
            return {
                windSpeed: Math.round(kc.wind_speed || 0),
                waveHeight: parseFloat((kc.wave_height || 0).toFixed(1)),
                wavePeriod: Math.round(kc.wave_period),
                waveDirection: kc.wave_direction || 0,
                source: 'grid',
                at: _koreaWxAt
            };
        }
        // 기상 자료가 없으면 고정 가정값(보통 바다) — 파주기는 0(모름)이라 공진 판정은 하지 않는다
        var fallback = { windSpeed: 10, waveHeight: 1.5, wavePeriod: 0, waveDirection: 0, source: 'none' };

        if (!lat || !lon || typeof _wxData === 'undefined') return fallback;

        var marine = _wxData.marine;
        var wind = _wxData.wind;
        if (!marine || !marine.points || !wind || !wind.points) return fallback;

        // Find nearest marine point
        var nearestMarine = null;
        var minDist = Infinity;
        for (var i = 0; i < marine.points.length; i++) {
            var p = marine.points[i];
            var d = (p.lat - lat) * (p.lat - lat) + (p.lon - lon) * (p.lon - lon);
            if (d < minDist) { minDist = d; nearestMarine = p; }
        }

        // Find nearest wind point
        var nearestWind = null;
        minDist = Infinity;
        for (var j = 0; j < wind.points.length; j++) {
            var pw = wind.points[j];
            var dw = (pw.lat - lat) * (pw.lat - lat) + (pw.lon - lon) * (pw.lon - lon);
            if (dw < minDist) { minDist = dw; nearestWind = pw; }
        }

        return {
            windSpeed: nearestWind ? Math.round(nearestWind.wind_speed || 0) : fallback.windSpeed,
            waveHeight: nearestMarine ? parseFloat((nearestMarine.wave_height || 0).toFixed(1)) : fallback.waveHeight,
            // 백엔드는 없는 주기를 0 으로 준다 — 8초로 지어내면 거짓 공진 판정이 나온다
            wavePeriod: (nearestMarine && nearestMarine.wave_period > 0) ? Math.round(nearestMarine.wave_period) : 0,
            waveDirection: nearestMarine ? (nearestMarine.wave_direction || 0) : fallback.waveDirection,
            source: nearestMarine ? 'grid' : 'none',
            at: marine.timestamp || null
        };
    }

    // ── Helpers ──
    function getContainer() {
        return document.getElementById('dedicated-roll-prediction');
    }

    function getShipTypeKey(ship) {
        if (!ship || !ship.type) return 'other';
        var t = ship.type.toLowerCase();
        if (t.indexOf('cargo') !== -1) return 'cargo';
        if (t.indexOf('tanker') !== -1) return 'tanker';
        if (t.indexOf('passenger') !== -1) return 'passenger';
        if (t.indexOf('fishing') !== -1) return 'fishing';
        if (t.indexOf('military') !== -1) return 'military';
        if (t.indexOf('tug') !== -1) return 'tug';
        // Check for type numeric codes if present
        var code = parseInt(ship.type, 10);
        if (!isNaN(code)) {
            if (code >= 70 && code <= 79) return 'cargo';
            if (code >= 80 && code <= 89) return 'tanker';
            if (code >= 60 && code <= 69) return 'passenger';
            if (code >= 35 && code <= 36) return 'military';
            if (code >= 30 && code <= 39) return 'fishing';
            if (code === 52 || code === 53) return 'tug';
        }
        return 'other';
    }

    var SHIP_TYPE_KO = {
        cargo: '화물선', tanker: '탱커', passenger: '여객선',
        fishing: '어선', military: '군함', tug: '예인선', other: '기타'
    };

    function _escHtml(s) {
        return String(s).replace(/[&<>"]/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
        });
    }

    // Rough distance (km) from the centre of Korean waters (equirectangular approx).
    var _KR_CENTER = { lat: 36.0, lon: 128.5 };
    function _distFromKoreaKm(lat, lon) {
        if (lat == null || lon == null || isNaN(lat) || isNaN(lon)) return 99999;
        var dLat = lat - _KR_CENTER.lat;
        var dLon = (lon - _KR_CENTER.lon) * Math.cos(_KR_CENTER.lat * Math.PI / 180);
        return Math.sqrt(dLat * dLat + dLon * dLon) * 111;
    }

    // Pick vessels for the empty-state quick picker, ranked by Korea-nearshore
    // proximity + vessel size (roll prediction matters most for large ships, and
    // the demo context is domestic). Each entry carries enough info (type / length
    // / speed / proximity) for the user to choose with a rationale.
    function _pickCandidateShips(limit) {
        limit = limit || 10;
        var map = window.shipDataMap || {};
        var keys = Object.keys(map);
        var scored = [];
        for (var i = 0; i < keys.length; i++) {
            var s = map[keys[i]];
            if (!s) continue;
            var mmsi = s.mmsi || keys[i];
            var len = parseFloat(s.length) || 0;
            var lat = parseFloat(s.lat), lon = parseFloat(s.lng);
            var dist = _distFromKoreaKm(lat, lon);
            var sog = parseFloat(s.sog);
            var typeKo = SHIP_TYPE_KO[getShipTypeKey(s)] || '기타';
            var hasName = s.name && s.name !== 'UNKNOWN';
            // Nearshore bonus (up to ~1500km) weighted with length.
            var score = Math.max(0, 1500 - dist) * 0.3 + len;
            scored.push({
                mmsi: mmsi,
                name: hasName ? _escHtml(s.name) : ('MMSI ' + mmsi),
                typeKo: typeKo,
                lenTxt: len ? Math.round(len) + 'm' : null,
                sogTxt: (sog > 0 && sog < 60) ? sog.toFixed(1) + ' kn' : null,   // 102.3 = AIS '속력 없음'
                near: dist < 600,
                distTxt: dist < 99999 ? (dist < 1 ? '0km' : Math.round(dist) + 'km') : null,
                score: score
            });
        }
        scored.sort(function (a, b) { return b.score - a.score; });
        return scored.slice(0, limit);
    }

    function _closeToGlobe() {
        if (window.LayoutManager) LayoutManager.closeDedicatedPanel();
    }

    function _showShipPicker(container) {
        var ds = document.getElementById('dedicatedScreen');
        if (ds) ds.classList.add('ds-see-through');
        var ships = _pickCandidateShips(10);
        var el = document.createElement('div');
        el.className = 'rv-sim rv-pick';
        el.innerHTML =
            '<section class="rv-pick-card rv-glass-panel" role="dialog" aria-modal="true" aria-labelledby="rv-pick-title">' +
                '<header class="rv-pick-head">' +
                    '<div><h2 id="rv-pick-title">횡요 시뮬레이터</h2>' +
                    '<p>흔들림을 볼 배를 고르세요. 지구본에서 배를 눌러 열어도 됩니다.</p></div>' +
                    '<button type="button" class="rv-icon-btn" id="rv-pick-close" aria-label="지구본으로"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>' +
                '</header>' +
                (ships.length
                    ? '<div class="rv-grp">추적 중인 선박 · 한국 근해 우선</div><div class="rv-pick-list">' + ships.map(function (sh) {
                        var meta = [sh.typeKo, sh.lenTxt, sh.sogTxt, sh.distTxt && ('한국 ' + sh.distTxt)].filter(Boolean).join(' · ');
                        return '<button type="button" class="rv-pick-row" data-mmsi="' + sh.mmsi + '">' +
                            '<span class="rv-pick-main"><b>' + _escHtml(sh.name) + '</b><small>' + meta + '</small></span>' +
                            '<i class="fa-solid fa-chevron-right" aria-hidden="true"></i></button>';
                    }).join('') + '</div>'
                    : '<p class="rv-pick-empty">추적 중인 선박이 아직 없습니다. 선박 정보가 들어오면 여기에 나타납니다.</p>') +
            '</section>';
        container.appendChild(el);
        el.addEventListener('click', function (e) {
            if (e.target === el || e.target.closest('#rv-pick-close')) { _closeToGlobe(); return; }
            var row = e.target.closest('.rv-pick-row');
            if (row) load(row.dataset.mmsi);
        });
        _onKeyDown = function (e) { if (e.key === 'Escape') _closeToGlobe(); };
        document.addEventListener('keydown', _onKeyDown);
        var first = el.querySelector('.rv-pick-row') || el.querySelector('#rv-pick-close');
        if (first) setTimeout(function () { first.focus({ preventScroll: true }); }, 350);   // 화면 미끄러져 들어온 뒤
    }

    function easeOutCubic(t) {
        return 1 - Math.pow(1 - t, 3);
    }

    // 들어올 때 멀리서 → 기본 시점(선미 3/4)으로. 선체 기준 좌표라 침로와 무관하게 같은 쪽에서 본다.
    var CAM_START = { x: -70, y: 22, z: 60 };

    // 선체-로컬 좌표(+x=선수, +z=우현)를 지금 선수방위로 돌려 월드 오프셋으로
    function _presetOffset(pos) {
        var h = (baseHeading + (turnScenarioActive ? turnHeading : 0)) * Math.PI / 180;
        var c = Math.cos(h), sn = Math.sin(h);
        return { x: c * pos.x + sn * pos.z, y: pos.y, z: -sn * pos.x + c * pos.z };
    }

    function animateCamera(elapsed) {
        if (!cameraAnimating) return;

        var t = Math.min((elapsed - cameraAnimStart) / CAMERA_ANIM_DURATION, 1);
        var e = easeOutCubic(t);
        var a = _presetOffset(CAM_START), b = _presetOffset(introCamPos || CAM_PRESETS[0].pos);

        camera.position.set(
            shipWorldPos.x + a.x + (b.x - a.x) * e,
            a.y + (b.y - a.y) * e,
            shipWorldPos.z + a.z + (b.z - a.z) * e
        );
        camera.lookAt(shipWorldPos.x, 2, shipWorldPos.z);

        if (t >= 1) {
            cameraAnimating = false;
            camFollow.x = shipWorldPos.x;
            camFollow.z = shipWorldPos.z;
            if (controls) {
                controls.target.set(shipWorldPos.x, 2, shipWorldPos.z);
                controls.enabled = true;
                controls.update();
            }
        }
    }

    // ── load(mmsi) ──
    function load(mmsi, options) {
        dispose();
        _fetchKoreaWx();   // 10분 지났으면 다음 열기를 위해 새로 받아 둔다
        introCamPos = null;
        options = options || {};

        // Stop proximity tracking — modal & globe lines tied to the previously selected ship are
        // irrelevant in the roll viewer, and updateProximity() ticks would otherwise re-spawn the modal.
        if (typeof window.clearProximity === 'function') {
            window.clearProximity();
        } else if (typeof window.closeNearbyModal === 'function') {
            window.closeNearbyModal();
        }

        var container = getContainer();
        if (!container) return;

        currentMmsi = mmsi;
        lastMmsi = mmsi;

        // 배를 아직 안 골랐으면 — 어둡게 깐 지구본 위 유리 카드로 고른다(라이브 화면과 같은 세계 안에서)
        if (!mmsi || (!options.ship && (!window.shipDataMap || !window.shipDataMap[mmsi]))) {
            _showShipPicker(container);
            return;
        }

        var ship = options.ship || window.shipDataMap[mmsi];
        shipType = getShipTypeKey(ship);
        rollParams = ROLL_PARAMS[shipType] || ROLL_PARAMS['other'];
        naturalRollPeriod = _estimateRollPeriod(ship, shipType);
        _sceneScale = RollPhysics.sceneScale(RollPhysics.shipDims(ship, shipType).lengthM);

        // Set ship speed from SOG, capped to realistic range (max 30kt for most ships)
        var rawSog = parseFloat(ship.sog);
        sogSignalLost = false;
        var defaultSpeeds = { cargo: 12, tanker: 11, passenger: 18, fishing: 8, military: 20, tug: 10, other: 12 };
        if (!isNaN(rawSog) && Math.abs(rawSog - 102.3) < 0.2) {
            sogSignalLost = true;
            shipSpeed = defaultSpeeds[shipType] || 12;
        } else if (!isNaN(rawSog) && rawSog > 0 && rawSog <= 35) {
            shipSpeed = rawSog;
        } else {
            shipSpeed = defaultSpeeds[shipType] || 12;
        }

        // Get real weather from nearest grid point, fallback to random
        _baseWeather = options.weather || findNearestWeather(ship.lat, ship.lng !== undefined ? ship.lng : ship.lon);
        _baseShipSpeed = shipSpeed;
        _scenarioOverride = null;
        _timeScale = 1.0;
        simWaveTime = 0;
        _heavePos = 0; _heaveVel = 0; _yawSmooth = 0;
        weather = Object.assign({}, _baseWeather);

        // 실제 침로에서 시작 — 판정이 '지금 이 배'에 대한 것이 되게. 정보가 없으면 정면파.
        _realHeading = _aisHeading(ship);
        if (_realHeading === null) _realHeading = weather.waveDirection || 0;
        baseHeading = _realHeading;
        _turnMaxRudder = 35;
        _compare = false;
        splitView = false;
        _riskWin = RollRisk.createWindow();
        _riskAccum = 0; _judgeAccum = 0; _riskResetAt = 0;

        // 화면: 3D 무대(전체) 위에 유리 판 — 제목 줄 · 판정 카드 · 조건 패널 · 카메라 · 상세 서랍
        var layout = document.createElement('div');
        layout.className = 'roll-viewer-layout rv-sim';
        var canvasWrap = document.createElement('div');
        canvasWrap.className = 'roll-viewer-canvas-wrap rv-stage';
        canvasWrap.id = 'rv-stage';
        layout.appendChild(canvasWrap);
        layout.appendChild(buildBackButton());
        layout.appendChild(buildTitleBar(ship));
        layout.appendChild(buildVerdictCard());
        layout.appendChild(buildConditionsPanel());
        layout.appendChild(buildCameraSeg());
        layout.appendChild(buildDrawer(ship));
        container.appendChild(layout);

        // 수중 틴트 오버레이 — 카메라가 수면 아래로 내려가면 페이드인 (잠수 뷰).
        _underwaterTintEl = document.createElement('div');
        _underwaterTintEl.className = 'rv-underwater-tint';
        canvasWrap.appendChild(_underwaterTintEl);
        canvasWrap.appendChild(buildCompareLabels());

        _bindConditions();
        _onKeyDown = function (e) { if (e.key === 'Escape' && _drawerOpen) _setDrawer(false); };
        document.addEventListener('keydown', _onKeyDown);

        // Init Three.js
        initScene(canvasWrap);
        buildSky();
        buildSun();   // sunPosition 따라가는 부드러운 태양 (위치 고정 + 톤다운)
        buildWater();
        buildShip(shipType);
        if (shipGroup) _clonePredShip();   // 예측 선박(반투명 실루엣)은 모델 비교 때만 보인다
        // 초기 분위기(기본 한낮)에 맞춰 선실 창 발광을 끈다 — 대낮에 불 켜진 창 방지.
        _applyMoodToShipEmissive();

        buildContactShadow();
        buildSpray();
        _qSamples = []; _qStart = 0; _qChecks = 0;
        _applyQualityTier(_qTier);
        startAnimation();
        _initHistories();
        _conditionsChanged();
    }

    // 무대는 화면 전체 — 유리 판(왼쪽 레일 · 오른쪽 조건 패널 · 위 제목 줄과 판정 카드 · 아래 카메라)을 뺀
    // 가운데에 배가 오게 화면 중심을 옮긴다. 나눠보기는 반쪽마다 가운데라 renderSplit 이 지운다.
    var STAGE_INSET = { left: 92, right: 324, top: 200, bottom: 56 };   /* CSS --rv-left 와 같게 */
    function applyPanelViewOffset(w, h) {
        if (!camera) return;
        if (w > 900) camera.setViewOffset(w, h, (STAGE_INSET.right - STAGE_INSET.left) / 2, (STAGE_INSET.bottom - STAGE_INSET.top) / 2, w, h);
        else camera.clearViewOffset();
    }

    // ── initScene(container) ──
    function initScene(container) {
        var THREE = window.THREE;

        scene = new THREE.Scene();
        // 하늘 셰이더가 뜨기 전 초기 프레임 — 앱 배경(#0a0e16)과 톤을 맞춰 밝은 플래시 방지
        scene.background = new THREE.Color(0x0d1420);

        var w = container.clientWidth;
        var h = container.clientHeight;
        var aspect = w / (h || 1);

        camera = new THREE.PerspectiveCamera(45, aspect, 0.1, 1000);
        camera.position.set(CAM_START.x, CAM_START.y, CAM_START.z);
        camera.lookAt(0, 2, 0);
        applyPanelViewOffset(w, h);

        renderer = new THREE.WebGLRenderer({ antialias: true });
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        var todPal = SKY_PALETTES[getActiveTod()];
        renderer.toneMappingExposure = todPal.exposure || 0.8;
        renderer.shadowMap.enabled = true;
        renderer.shadowMap.type = THREE.PCFSoftShadowMap;
        renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
        renderer.setSize(w, h);
        renderer.domElement.style.display = 'block';
        renderer.domElement.style.width = '100%';
        renderer.domElement.style.height = '100%';
        container.appendChild(renderer.domElement);

        // OrbitControls
        var OC = THREE.OrbitControls;
        controls = new OC(camera, renderer.domElement);
        controls.enableDamping = true;
        controls.dampingFactor = 0.05;
        controls.minDistance = 15;
        controls.maxDistance = 80;
        // 수면 아래로 내려가는 건 허용(수중 모드로 전환됨). 다만 완전 천저(nadir)까진 못 가게 제한.
        controls.maxPolarAngle = Math.PI * 0.9;
        controls.target.set(0, 2, 0);

        // Lights — adjusted by time of day
        var tod = getActiveTod();
        var pal = SKY_PALETTES[tod];
        mainDirLight = new THREE.DirectionalLight(pal.sunColor, pal.sunIntensity);
        var dirLight = mainDirLight;
        dirLight.position.set(30, 40, 20);
        dirLight.castShadow = true;
        dirLight.shadow.mapSize.width = 512;
        dirLight.shadow.mapSize.height = 512;
        dirLight.shadow.camera.near = 1;
        dirLight.shadow.camera.far = 100;
        dirLight.shadow.camera.left = -25;
        dirLight.shadow.camera.right = 25;
        dirLight.shadow.camera.top = 25;
        dirLight.shadow.camera.bottom = -25;
        dirLight.shadow.bias = -0.002;
        scene.add(dirLight);

        var wxMod = getWeatherModifiers();
        dirLight.intensity *= wxMod.sunIntensity;

        _fillLight = new THREE.DirectionalLight(0xaaccff, tod === 'night' ? 0.2 : 0.5);
        _fillLight.position.set(-20, 10, -10);
        scene.add(_fillLight);

        _ambLight = new THREE.AmbientLight(0xffffff, tod === 'night' ? 0.3 : 0.8);
        scene.add(_ambLight);

        // Hemisphere fill — sky tint from above, sea tint from below. Reads hull form
        // (rounded vs flat) far better than flat ambient alone; scaled per time-of-day.
        _hemiLight = new THREE.HemisphereLight(pal.fog, pal.waterColor, tod === 'night' ? 0.25 : 0.5);
        scene.add(_hemiLight);

        // Resize handler
        _resizeHandler = function () {
            if (!renderer || !camera) return;
            var ww = container.clientWidth;
            var hh = container.clientHeight;
            camera.aspect = ww / (hh || 1);
            applyPanelViewOffset(ww, hh);
            camera.updateProjectionMatrix();
            renderer.setSize(ww, hh);
            if (composer) composer.setSize(ww, hh);
        };
        window.addEventListener('resize', _resizeHandler);
        renderer._rollViewerResizeHandler = _resizeHandler;
        // 컨테이너 자체 크기 변화(하단 시뮬 패널이 열리며 무대를 위로 밀어낼 때 등)도 감지해
        // 렌더러/카메라를 동기화한다 — window resize 만으론 flex 리플로우를 못 잡는다.
        if (window.ResizeObserver) {
            _resizeObserver = new ResizeObserver(function () { _resizeHandler(); });
            _resizeObserver.observe(container);
        }

        // ── Post-processing ──
        var renderPass = new THREE.RenderPass(scene, camera);
        var wxMod2 = getWeatherModifiers();
        var bloomStrength = wxMod2.bloomStrength;
        // 레퍼런스 예제엔 블룸이 없음 — 과한 번짐의 주범이라 확 낮춘다.
        // threshold를 높여 가장 밝은 것(태양)만 살짝 번지게.
        var bloomPass = _bloomPass = new THREE.UnrealBloomPass(
            new THREE.Vector2(w, h),
            bloomStrength * 0.35,   // strength — 대폭 완화
            0.45,   // radius
            0.9     // threshold — 매우 밝은 표면(태양)만
        );

        composer = new THREE.EffectComposer(renderer);
        composer.addPass(renderPass);
        composer.addPass(bloomPass);

        // God Rays — dawn/dusk only
        if (tod === 'dawn' || tod === 'dusk') {
            var godRaysShader = {
                uniforms: {
                    tDiffuse: { value: null },
                    lightPos: { value: new THREE.Vector2(0.5, 0.5) },
                    exposure: { value: 0.18 },
                    decay: { value: 0.95 },
                    density: { value: 0.8 },
                    weight: { value: 0.4 },
                    samples: { value: 15 }
                },
                vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
                fragmentShader: [
                    'uniform sampler2D tDiffuse;',
                    'uniform vec2 lightPos;',
                    'uniform float exposure;',
                    'uniform float decay;',
                    'uniform float density;',
                    'uniform float weight;',
                    'varying vec2 vUv;',
                    'void main() {',
                    '    vec2 deltaUV = (vUv - lightPos) * density / 15.0;',
                    '    vec2 uv = vUv;',
                    '    vec4 color = texture2D(tDiffuse, vUv);',
                    '    float illumination = 1.0;',
                    '    for (int i = 0; i < 15; i++) {',
                    '        uv -= deltaUV;',
                    '        vec4 s = texture2D(tDiffuse, uv);',
                    '        s *= illumination * weight;',
                    '        color += s;',
                    '        illumination *= decay;',
                    '    }',
                    '    gl_FragColor = color * exposure;',
                    '}'
                ].join('\n')
            };
            godRaysShaderPass = new THREE.ShaderPass(godRaysShader);
            composer.addPass(godRaysShaderPass);
        }

        var satShader = {
            uniforms: {
                tDiffuse: { value: null },
                saturation: { value: wxMod2.saturation }
            },
            vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
            fragmentShader: 'uniform sampler2D tDiffuse; uniform float saturation; varying vec2 vUv; void main() { vec4 color = texture2D(tDiffuse, vUv); float lum = dot(color.rgb, vec3(0.299, 0.587, 0.114)); gl_FragColor = vec4(mix(vec3(lum), color.rgb, saturation), color.a); }'
        };
        saturationPass = new THREE.ShaderPass(satShader);
        composer.addPass(saturationPass);
    }

    // ── Time-of-day sky palettes ──
    function getTimeOfDay() {
        var h = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Seoul' })).getHours();
        if (h >= 5 && h < 7) return 'dawn';
        if (h >= 7 && h < 17) return 'day';
        if (h >= 17 && h < 19) return 'dusk';
        return 'night';
    }

    // The sky is now driven by an explicit user mood (시뮬레이션 패널 → 하늘), defaulting
    // to 'day' (golden / water.png) instead of the Seoul clock. getActiveTod() is what all
    // sky/sun/water/light builders read; the clock is only a fallback if no mood is set.
    var _activeMood = 'noon';    // default 한낮. 'day'(골든) | 'noon'(한낮) | 'dusk'(황혼) | 'night'(야간)
    function getActiveTod() { return _activeMood || getTimeOfDay(); }

    var SKY_PALETTES = {
        // exposure: ACESFilmic toneMappingExposure. The reference (Sean Bradley
        // gerstner-ocean / water.png) ships 0.5, but water.png itself reads brighter
        // than that here, so day = 0.78 — rich, contrasty water + warm horizon without
        // the washed-out 1.07 and without going dim. Other times warmed toward it.
        dawn: {
            top: 0x1a1a4a, mid: 0x4a3a6a, horizon: 0xd4856a, warm: 0xe8a070,
            bg: 0x3a3050, fog: 0x6a5060, sunColor: 0xffcc88, sunIntensity: 1.2,
            waterColor: 0x1a2a3d, exposure: 0.6
        },
        day: {
            top: 0x0055cc, mid: 0x0088ee, horizon: 0x40aaff, warm: 0x70c8ff,
            bg: 0x0077dd, fog: 0x3399ee, sunColor: 0xfffff0, sunIntensity: 2.0,
            // 0x001e0f(거의 검은 녹색)은 순백 글린트와 만나 '검은 유리'처럼 보였다 →
            // 딥 틸로 밝혀 물처럼. 여전히 어둑한 마린톤이되 검정은 아님.
            waterColor: 0x06303c, exposure: 0.78, bloom: 0,
            turbidity: 10, rayleigh: 2
        },
        // 한낮 — sun high, clear blue sky (low turbidity), bright bluer sea.
        noon: {
            top: 0x1a6fd0, mid: 0x3a9be0, horizon: 0x9cc9ee, warm: 0xe8f4ff,
            bg: 0x2a7fd0, fog: 0x8fbfe6, sunColor: 0xffffff, sunIntensity: 2.4,
            waterColor: 0x0a3d5c, exposure: 0.55, bloom: 0,
            turbidity: 2.2, rayleigh: 1.6   // 맑은 공기 — 뿌연 흰 하늘 대신 파란 하늘, 물색은 깊게
        },
        // 황혼 — 골든과 확실히 구분: 태양을 수평선까지 내리고(elev 1°) 더 어둡게(exp 0.5),
        // 짙은 주황·적색(sunColor)·어두운 물. 골든은 밝은 금빛, 황혼은 어둑한 노을.
        dusk: {
            top: 0x0a1430, mid: 0x3a2050, horizon: 0xd2502a, warm: 0xe87038,
            bg: 0x201838, fog: 0x4a2c38, sunColor: 0xff6a2c, sunIntensity: 0.9,
            waterColor: 0x0a1322, exposure: 0.5, turbidity: 10, rayleigh: 3
        },
        night: {
            top: 0x020810, mid: 0x0a1520, horizon: 0x1a2a3a, warm: 0x2a3040,
            bg: 0x060c18, fog: 0x101828, sunColor: 0x8899bb, sunIntensity: 0.4,
            waterColor: 0x000a15, exposure: 0.8
        }
    };

    // ── Weather-based visual modifiers ──
    function getWeatherModifiers() {
        if (!weather) {
            return { fogDensity: 0.00007, cloudOpacity: 0.5, sunIntensity: 1.0, saturation: 1.0, turbidity: 4, bloomStrength: 0.4 };
        }
        var ws = weather.windSpeed || 0;
        var wh = weather.waveHeight || 0;
        var severity = Math.min(1, Math.max(ws / 30, wh / 4));
        return {
            // 맑은 공기 — 예전의 우윳빛 안개(0.0003+0.0007·s)를 기본 ¼ 이하로, 악천후 추가분도 절반 이하로
            fogDensity: 0.00007 + severity * 0.0002,
            cloudOpacity: 0.3 + severity * 0.5,
            sunIntensity: 1.0 - severity * 0.5,
            saturation: 1.0 - severity * 0.3,
            turbidity: 3 + severity * 10,
            bloomStrength: Math.max(0, 0.4 - severity * 0.4)
        };
    }

    // ── Sun position by time of day ──
    function calcSunPosition(tod) {
        var THREE = window.THREE;
        var phi, theta;
        switch (tod) {
            case 'dawn':
                phi = THREE.MathUtils.degToRad(90 - 10);
                theta = THREE.MathUtils.degToRad(90);
                break;
            case 'day':
                // 레퍼런스(Sean Bradley gerstner-ocean / water.png) 기본값 그대로:
                // elevation 2° + azimuth 180° + turbidity 10 + exposure 0.5.
                // 낮은 태양이 수면에 긴 정반사(글린트) 길을 만들고 수평선이 따뜻해진다.
                phi = THREE.MathUtils.degToRad(90 - 2);
                theta = THREE.MathUtils.degToRad(180);
                break;
            case 'noon':
                // 한낮 — 태양 고도 40°(28°는 하늘이 하얗게 번짐), 정면. 또렷한 반사점.
                phi = THREE.MathUtils.degToRad(90 - 40);
                theta = THREE.MathUtils.degToRad(180);
                break;
            case 'dusk':
                // 노을 — 태양을 수평선 바로 위로(elev 1°), 카메라 정면(az 180)에 둬 길고 붉은
                // 글린트와 함께 확실한 '해넘이'. 골든(elev 2·밝음)과 톤·밝기로 구분된다.
                phi = THREE.MathUtils.degToRad(90 - 1);
                theta = THREE.MathUtils.degToRad(180);
                break;
            default:
                phi = THREE.MathUtils.degToRad(90 + 20);
                theta = THREE.MathUtils.degToRad(0);
                break;
        }
        var pos = new THREE.Vector3();
        pos.setFromSphericalCoords(1, phi, theta);
        return pos;
    }

    // ── Sky group — moves with ship so horizon never breaks ──
    var skyGroup = null;
    var skyMesh = null;
    var _skyEnvRT = null;          // PMREM render target holding the sky environment
    var sunPosition = null;
    var saturationPass = null;
    var godRaysShaderPass = null;

    // ── buildSky() — THREE.Sky for dawn/day/dusk, vertex-color dome for night ──
    function buildSky() {
        var THREE = window.THREE;
        var tod = getActiveTod();
        var pal = SKY_PALETTES[tod];

        // 안개 — 0.0004는 먼 바다를 회색으로 씻어버려 칙칙했다(레퍼런스엔 안개 없음).
        // 골든/한낮은 거의 0으로(맑은 수평선), 그 외 시간대는 약하게.
        scene.fog = new THREE.FogExp2(pal.fog, (tod === 'day' || tod === 'noon') ? 0.00006 : 0.0002);

        skyGroup = new THREE.Group();

        if (tod !== 'night' && THREE.Sky) {
            // Sky shader replaces scene.background
            scene.background = null;

            skyMesh = new THREE.Sky();
            skyMesh.scale.setScalar(450);

            var skyUniforms = skyMesh.material.uniforms;
            var wxMod = getWeatherModifiers();
            // turbidity/rayleigh per mood — 골든/황혼은 10/2(따뜻·뿌연), 한낮은 4/1.2(맑은 파랑).
            skyUniforms['turbidity'].value = pal.turbidity || 10;
            skyUniforms['rayleigh'].value = pal.rayleigh || 2;
            skyUniforms['mieCoefficient'].value = 0.005;
            skyUniforms['mieDirectionalG'].value = 0.8;

            sunPosition = calcSunPosition(tod);
            skyUniforms['sunPosition'].value.copy(sunPosition);

            // Render sky behind everything
            skyMesh.renderOrder = -1;

            skyGroup.add(skyMesh);

            // 노출은 시간대 팔레트값(day=0.5, 레퍼런스). 낮을수록 물이 진하고 글린트가 도드라진다.
            if (renderer) {
                renderer.toneMappingExposure = pal.exposure || 0.5;
            }

            // ── PMREM environment from the Sky (reference does this; the app didn't) ──
            // Gives the ship's PBR materials the same warm sky reflection so it sits
            // in the scene instead of looking flatly lit. (THREE.Water has its own
            // mirror reflection, so this is purely for the ship/other meshes.)
            try {
                if (renderer && THREE.PMREMGenerator) {
                    if (_skyEnvRT) { _skyEnvRT.dispose(); _skyEnvRT = null; }
                    var _pmrem = new THREE.PMREMGenerator(renderer);
                    _skyEnvRT = _pmrem.fromScene(skyMesh);
                    scene.environment = _skyEnvRT.texture;
                    _pmrem.dispose();
                }
            } catch (e) {
                console.warn('[roll-viewer] PMREM sky environment failed:', e);
            }
        } else {
            scene.background = new THREE.Color(pal.bg);
            // Night has no Sky shader → drop the (now stale, warm) daytime sky env so the
            // ship doesn't reflect a sunset at night.
            if (_skyEnvRT) { _skyEnvRT.dispose(); _skyEnvRT = null; }
            scene.environment = null;
            // Night — vertex-color sky dome
            var skyGeo = new THREE.SphereGeometry(400, 32, 16, 0, Math.PI * 2, 0, Math.PI / 2);
            var skyVertCount = skyGeo.attributes.position.count;
            var colors = new Float32Array(skyVertCount * 3);
            var topColor = new THREE.Color(pal.top);
            var midColor = new THREE.Color(pal.mid);
            var horizonColor = new THREE.Color(pal.horizon);
            var horizonWarm = new THREE.Color(pal.warm);
            var tmp = new THREE.Color();

            for (var i = 0; i < skyVertCount; i++) {
                var y = skyGeo.attributes.position.getY(i);
                var t = Math.max(0, y / 400);
                if (t < 0.05) {
                    tmp.copy(horizonWarm).lerp(horizonColor, t / 0.05);
                } else if (t < 0.3) {
                    tmp.copy(horizonColor).lerp(midColor, (t - 0.05) / 0.25);
                } else {
                    tmp.copy(midColor).lerp(topColor, (t - 0.3) / 0.7);
                }
                colors[i * 3] = tmp.r;
                colors[i * 3 + 1] = tmp.g;
                colors[i * 3 + 2] = tmp.b;
            }
            skyGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
            var skyMat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide });
            skyGroup.add(new THREE.Mesh(skyGeo, skyMat));

            // Stars
            var starCount = tod === 'night' ? 300 : 100;
            var starGeo = new THREE.BufferGeometry();
            var starPos = new Float32Array(starCount * 3);
            for (var s = 0; s < starCount; s++) {
                var sTheta = Math.random() * Math.PI * 2;
                var sPhi = Math.random() * Math.PI * 0.45;
                var r = 380;
                starPos[s * 3] = r * Math.sin(sPhi) * Math.cos(sTheta);
                starPos[s * 3 + 1] = r * Math.cos(sPhi);
                starPos[s * 3 + 2] = r * Math.sin(sPhi) * Math.sin(sTheta);
            }
            starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
            var starMat = new THREE.PointsMaterial({
                color: 0xffffff,
                size: tod === 'night' ? 1.2 : 0.7,
                transparent: true,
                opacity: tod === 'night' ? 0.8 : 0.4
            });
            skyGroup.add(new THREE.Points(starGeo, starMat));

            // Moon for night
            if (tod === 'night') {
                var moonCanvas = document.createElement('canvas');
                moonCanvas.width = 128;
                moonCanvas.height = 128;
                var ctx = moonCanvas.getContext('2d');
                var glow = ctx.createRadialGradient(64, 64, 20, 64, 64, 64);
                glow.addColorStop(0, 'rgba(220,230,255,0.9)');
                glow.addColorStop(0.3, 'rgba(200,215,240,0.4)');
                glow.addColorStop(0.6, 'rgba(150,170,200,0.1)');
                glow.addColorStop(1, 'rgba(100,120,150,0)');
                ctx.fillStyle = glow;
                ctx.fillRect(0, 0, 128, 128);
                ctx.beginPath();
                ctx.arc(64, 64, 18, 0, Math.PI * 2);
                ctx.fillStyle = 'rgba(230,235,245,0.95)';
                ctx.fill();
                var moonTex = new THREE.CanvasTexture(moonCanvas);
                var moonMat = new THREE.SpriteMaterial({ map: moonTex, transparent: true, depthWrite: false });
                var moonSprite = new THREE.Sprite(moonMat);
                moonSprite.position.set(150, 200, -100);
                moonSprite.scale.set(60, 60, 1);
                skyGroup.add(moonSprite);
            }

            sunPosition = calcSunPosition(tod);
        }

        scene.add(skyGroup);
        buildClouds(THREE, tod);
    }

    var _cloudSprites = [];  // for per-sprite animation

    function _makeCloudCanvas(w, h, painter) {
        var c = document.createElement('canvas');
        c.width = w; c.height = h;
        painter(c.getContext('2d'), w, h);
        return new THREE.CanvasTexture(c);
    }

    function buildClouds(THREE, tod) {
        cloudGroup = new THREE.Group();
        _cloudSprites = [];
        var isNight = tod === 'night';
        var isDusk = tod === 'dusk' || tod === 'dawn';

        // ── Layer 1: Horizon mist band (skip when Sky shader is active) ──
        if (!skyMesh) {
            var mistTex = _makeCloudCanvas(512, 64, function (ctx, w, h) {
                var mc = isNight ? [15, 20, 35] : isDusk ? [180, 150, 120] : [220, 235, 250];
                var g = ctx.createLinearGradient(0, 0, 0, h);
                g.addColorStop(0, 'rgba(' + mc.join(',') + ',0)');
                g.addColorStop(0.3, 'rgba(' + mc.join(',') + ',0.35)');
                g.addColorStop(0.6, 'rgba(' + mc.join(',') + ',0.25)');
                g.addColorStop(1, 'rgba(' + mc.join(',') + ',0)');
                ctx.fillStyle = g;
                ctx.fillRect(0, 0, w, h);
            });
            for (var m = 0; m < 14; m++) {
                var ma = (m / 14) * Math.PI * 2;
                var mMat = new THREE.SpriteMaterial({ map: mistTex, transparent: true, opacity: isNight ? 0.25 : 0.45, depthWrite: false });
                var mSp = new THREE.Sprite(mMat);
                mSp.position.set(280 * Math.cos(ma), 12 + Math.random() * 8, 280 * Math.sin(ma));
                mSp.scale.set(200, 28, 1);
                cloudGroup.add(mSp);
            }
        }

        // ── Layer 2: Cumulus puffs — volumetric-look billboards ──
        if (!isNight) {
            // Generate several unique cumulus textures
            var cumulusTextures = [];
            for (var ct = 0; ct < 4; ct++) {
                var seed = ct;
                cumulusTextures.push(_makeCloudCanvas(256, 256, function (ctx, w, h) {
                    ctx.clearRect(0, 0, w, h);
                    // Build up cloud from overlapping radial gradients
                    var cx = w / 2, cy = h / 2;
                    var puffs = 8 + Math.floor(Math.random() * 6);
                    for (var p = 0; p < puffs; p++) {
                        var px = cx + (Math.random() - 0.5) * w * 0.5;
                        var py = cy + (Math.random() - 0.5) * h * 0.35 + h * 0.05;
                        var pr = 30 + Math.random() * 55;
                        var rg = ctx.createRadialGradient(px, py, 0, px, py, pr);
                        var baseAlpha = 0.25 + Math.random() * 0.2;
                        if (isDusk) {
                            // warm tint for dawn/dusk
                            rg.addColorStop(0, 'rgba(255,230,200,' + (baseAlpha + 0.1) + ')');
                            rg.addColorStop(0.4, 'rgba(255,220,190,' + baseAlpha + ')');
                            rg.addColorStop(1, 'rgba(255,210,180,0)');
                        } else {
                            rg.addColorStop(0, 'rgba(255,255,255,' + (baseAlpha + 0.15) + ')');
                            rg.addColorStop(0.3, 'rgba(250,252,255,' + baseAlpha + ')');
                            rg.addColorStop(0.7, 'rgba(240,245,255,' + (baseAlpha * 0.4) + ')');
                            rg.addColorStop(1, 'rgba(230,240,250,0)');
                        }
                        ctx.fillStyle = rg;
                        ctx.fillRect(0, 0, w, h);
                    }
                    // (어두운 바닥 그림자 제거 — NormalBlending 에선 이게 구름을 '먹구름'처럼
                    //  회색으로 깔아버렸다. 흰 구름은 밝게만 유지.)
                }));
            }

            // 구름 끔(0) — HDR THREE.Sky 위에 LDR 흰 구름 스프라이트를 합성하면 밝은 하늘보다
            // 어두워져 '먹구름 얼룩'이 된다. 참고 예제들처럼 깨끗한 하늘이 더 사실적.
            // (나중에 HDR-bright 구름으로 제대로 다시 넣을 수 있음)
            var cumulusCount = 0;
            for (var ci = 0; ci < cumulusCount; ci++) {
                var ca = (ci / cumulusCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.6;
                var cd = 120 + Math.random() * 160;
                var cTex = cumulusTextures[ci % cumulusTextures.length];
                // NormalBlending — 구름은 빛을 더하는(가산) 게 아니라 가리는 것. 가산은
                // 겹칠수록 밝아져 '빛나는 가짜 덩어리'로 보였다. 일반 알파 합성으로 자연스럽게.
                var cMat = new THREE.SpriteMaterial({ map: cTex, transparent: true, opacity: 0.7 + Math.random() * 0.25, depthWrite: false, blending: THREE.NormalBlending });
                var cSp = new THREE.Sprite(cMat);
                var cHeight = 35 + Math.random() * 30;
                var cScaleX = 50 + Math.random() * 40;
                var cScaleY = 20 + Math.random() * 15;
                cSp.position.set(cd * Math.cos(ca), cHeight, cd * Math.sin(ca));
                cSp.scale.set(cScaleX, cScaleY, 1);
                cloudGroup.add(cSp);
                _cloudSprites.push({
                    sprite: cSp,
                    baseY: cHeight,
                    driftSpeed: 0.3 + Math.random() * 0.8,
                    bobAmp: 0.5 + Math.random() * 1.0,
                    bobFreq: 0.1 + Math.random() * 0.15,
                    angle: ca,
                    dist: cd,
                    baseOpacity: cMat.opacity,
                    mat: cMat
                });
            }
        }

        // ── Layer 3: Cirrus wisps — high altitude, thin streaks ──
        if (!isNight) {
            var cirrusTextures = [];
            for (var wt = 0; wt < 3; wt++) {
                cirrusTextures.push(_makeCloudCanvas(512, 64, function (ctx, w, h) {
                    ctx.clearRect(0, 0, w, h);
                    var strokes = 4 + Math.floor(Math.random() * 5);
                    for (var s = 0; s < strokes; s++) {
                        var sx = 20 + Math.random() * 80;
                        var sy = 15 + Math.random() * 34;
                        var ex = sx + 180 + Math.random() * 250;
                        var cy = sy + (Math.random() - 0.5) * 20;
                        ctx.strokeStyle = isDusk
                            ? 'rgba(255,220,190,' + (0.25 + Math.random() * 0.35) + ')'
                            : 'rgba(255,255,255,' + (0.2 + Math.random() * 0.35) + ')';
                        ctx.lineWidth = 1.5 + Math.random() * 3;
                        ctx.lineCap = 'round';
                        ctx.filter = 'blur(1px)';
                        ctx.beginPath();
                        ctx.moveTo(sx, sy);
                        ctx.bezierCurveTo(sx + 60, cy - 5, ex - 60, cy + 5, ex, sy + (Math.random() - 0.5) * 10);
                        ctx.stroke();
                        ctx.filter = 'none';
                    }
                }));
            }

            var cirrusCount = 8;
            for (var wi = 0; wi < cirrusCount; wi++) {
                var wa = (wi / cirrusCount) * Math.PI * 2 + Math.random() * 0.4;
                var wd = 130 + Math.random() * 120;
                var wTex = cirrusTextures[wi % cirrusTextures.length];
                var wMat = new THREE.SpriteMaterial({ map: wTex, transparent: true, opacity: 0.5 + Math.random() * 0.3, depthWrite: false, blending: THREE.AdditiveBlending });
                var wSp = new THREE.Sprite(wMat);
                var wH = 70 + Math.random() * 40;
                wSp.position.set(wd * Math.cos(wa), wH, wd * Math.sin(wa));
                wSp.scale.set(130 + Math.random() * 90, 10 + Math.random() * 8, 1);
                cloudGroup.add(wSp);
                _cloudSprites.push({
                    sprite: wSp,
                    baseY: wH,
                    driftSpeed: 0.6 + Math.random() * 1.0,
                    bobAmp: 0.3,
                    bobFreq: 0.05 + Math.random() * 0.05,
                    angle: wa,
                    dist: wd,
                    baseOpacity: wMat.opacity,
                    mat: wMat
                });
            }
        }

        // ── Night: subtle dark clouds for moonlit silhouettes ──
        if (isNight) {
            var nightTex = _makeCloudCanvas(256, 128, function (ctx, w, h) {
                ctx.clearRect(0, 0, w, h);
                for (var p = 0; p < 6; p++) {
                    var px = w * 0.3 + Math.random() * w * 0.4;
                    var py = h * 0.4 + Math.random() * h * 0.2;
                    var pr = 25 + Math.random() * 35;
                    var rg = ctx.createRadialGradient(px, py, 0, px, py, pr);
                    rg.addColorStop(0, 'rgba(30,35,55,0.2)');
                    rg.addColorStop(0.6, 'rgba(20,25,45,0.1)');
                    rg.addColorStop(1, 'rgba(10,15,30,0)');
                    ctx.fillStyle = rg;
                    ctx.fillRect(0, 0, w, h);
                }
            });
            for (var ni = 0; ni < 6; ni++) {
                var na = (ni / 6) * Math.PI * 2 + Math.random() * 0.5;
                var nd = 150 + Math.random() * 100;
                var nMat = new THREE.SpriteMaterial({ map: nightTex, transparent: true, opacity: 0.35, depthWrite: false });
                var nSp = new THREE.Sprite(nMat);
                var nH = 40 + Math.random() * 25;
                nSp.position.set(nd * Math.cos(na), nH, nd * Math.sin(na));
                nSp.scale.set(80 + Math.random() * 50, 20 + Math.random() * 12, 1);
                cloudGroup.add(nSp);
                _cloudSprites.push({
                    sprite: nSp, baseY: nH, driftSpeed: 0.2 + Math.random() * 0.3,
                    bobAmp: 0.3, bobFreq: 0.04, angle: na, dist: nd,
                    baseOpacity: 0.35, mat: nMat
                });
            }
        }

        scene.add(cloudGroup);
    }

    // ── buildSun() — sun or moon disc in the sky ──
    var sunMesh = null;
    function buildSun() {
        var THREE = window.THREE;
        var tod = getActiveTod();
        // THREE.Sky already renders the sun through atmospheric scattering. A second
        // hand-built disc landed slightly off the Sky's sun and read as a weird "extra
        // sun" at golden hour, so for 골든/황혼 we let the Sky provide it. But at 한낮 the
        // high sun + clear (low-turbidity) sky barely shows a disc, so there we DO draw a
        // crisp one — placed exactly at the Sky's sunPosition so it reinforces, not doubles.
        if (skyMesh && tod !== 'noon') return;
        var isSun = (tod === 'day' || tod === 'noon' || tod === 'dawn' || tod === 'dusk');

        // 한낮은 맑은 파란 하늘이라 THREE.Sky 자체 해가 거의 안 보인다 → 크고 또렷한
        // 순백 디스크 + 큰 광륜으로 확실히 보이게. (다른 시간대는 종전대로 은은하게.)
        var isNoon = (tod === 'noon');
        var size = isNoon ? 10 : (isSun ? 6 : 4);
        var color = isNoon ? 0xffffff : tod === 'day' ? 0xfff2d0 : tod === 'dawn' ? 0xffcc88 : tod === 'dusk' ? 0xff8844 : 0xddeeff;

        var geo = new THREE.SphereGeometry(size, 24, 24);
        var mat = new THREE.MeshBasicMaterial({
            color: color,
            transparent: true,
            opacity: isNoon ? 1.0 : (tod === 'night' ? 0.6 : 0.75),
            depthWrite: false
        });
        sunMesh = new THREE.Mesh(geo, mat);

        // THREE.Sky 의 해와 같은 방향(sunPosition)에 배치 — 두 해가 어긋나지 않게.
        if (!sunPosition) return;
        sunMesh.position.copy(sunPosition).multiplyScalar(400);
        sunMesh.renderOrder = 1;   // 하늘 위에 확실히 그려지도록
        (skyGroup || scene).add(sunMesh);

        // Glow sprite around sun/moon — 한낮은 더 밝고 크게.
        var glowCanvas = document.createElement('canvas');
        glowCanvas.width = 128;
        glowCanvas.height = 128;
        var gCtx = glowCanvas.getContext('2d');
        var glowGrad = gCtx.createRadialGradient(64, 64, 0, 64, 64, 64);
        var glowColor = isSun ? 'rgba(255,250,225,' : 'rgba(200,220,255,';
        glowGrad.addColorStop(0, glowColor + (isNoon ? '0.85)' : '0.4)'));
        glowGrad.addColorStop(0.35, glowColor + (isNoon ? '0.32)' : '0.1)'));
        glowGrad.addColorStop(0.7, glowColor + (isNoon ? '0.08)' : '0.04)'));
        glowGrad.addColorStop(1, glowColor + '0)');
        gCtx.fillStyle = glowGrad;
        gCtx.fillRect(0, 0, 128, 128);

        var glowTex = new THREE.CanvasTexture(glowCanvas);
        var glowMat = new THREE.SpriteMaterial({
            map: glowTex,
            transparent: true,
            opacity: isNoon ? 0.85 : (isSun ? 0.35 : 0.2),
            depthWrite: false,
            blending: isNoon ? THREE.AdditiveBlending : THREE.NormalBlending
        });
        var glowSprite = new THREE.Sprite(glowMat);
        var glowScale = isNoon ? size * 7 : size * 5;
        glowSprite.scale.set(glowScale, glowScale, 1);
        glowSprite.position.copy(sunMesh.position);
        glowSprite.renderOrder = 1;
        (skyGroup || scene).add(glowSprite);
    }

    // ── buildWake() — foam particle trail behind ship ──
    var wakePoints = null;
    var wakeParticles = [];
    var WAKE_COUNT = 80;

    function buildWake() {
        var THREE = window.THREE;

        // Procedural foam dot texture
        var canvas = document.createElement('canvas');
        canvas.width = 16;
        canvas.height = 16;
        var ctx = canvas.getContext('2d');
        var grad = ctx.createRadialGradient(8, 8, 0, 8, 8, 8);
        grad.addColorStop(0, 'rgba(255,255,255,0.8)');
        grad.addColorStop(0.5, 'rgba(255,255,255,0.3)');
        grad.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, 16, 16);
        var tex = new THREE.CanvasTexture(canvas);

        var positions = new Float32Array(WAKE_COUNT * 3);
        var sizes = new Float32Array(WAKE_COUNT);

        for (var i = 0; i < WAKE_COUNT; i++) {
            var t = i / WAKE_COUNT;
            var spread = t * 4;
            var side = (i % 2 === 0) ? 1 : -1;
            positions[i * 3] = -8 - t * 25;                          // X: trail behind stern
            positions[i * 3 + 1] = 0.1;                              // Y: just above water
            positions[i * 3 + 2] = side * spread * (0.5 + Math.random() * 0.5); // Z: V spread
            sizes[i] = 0.4 + t * 1.2;
            wakeParticles.push({
                baseX: positions[i * 3],
                baseZ: positions[i * 3 + 2],
                phase: Math.random() * Math.PI * 2
            });
        }

        var geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        geo.setAttribute('size', new THREE.BufferAttribute(sizes, 1));

        var mat = new THREE.PointsMaterial({
            map: tex,
            color: 0xffffff,
            size: 1.5,
            transparent: true,
            opacity: 0.3,
            depthWrite: false,
            sizeAttenuation: true
        });
        wakePoints = new THREE.Points(geo, mat);
        scene.add(wakePoints);
    }


    // ── Turning scenario ──
    // ══ 화면 판 — 3D 무대(전체) 위에 유리 판: 제목 줄 · 판정 카드 · 조건 패널 · 카메라 · 상세 서랍 ══

    function _txt(id, s) {
        var e = document.getElementById(id);
        if (e && e.textContent !== s) e.textContent = s;
    }

    function _debounce(fn, ms) {
        var t = null;
        return function () {
            var a = arguments;
            clearTimeout(t);
            t = setTimeout(function () { fn.apply(null, a); }, ms);
        };
    }

    var DIR8_KO = ['북', '북동', '동', '남동', '남', '남서', '서', '북서'];
    function _bearingKo(d) { return DIR8_KO[Math.round((((d % 360) + 360) % 360) / 45) % 8]; }

    // AIS 선수방위(없으면 대지침로) — 511·360 은 '정보 없음'
    function _aisHeading(ship) {
        var h = parseFloat(ship && ship.heading);
        if (h >= 0 && h < 360) return h;
        var c = parseFloat(ship && ship.cog);
        if (c >= 0 && c < 360) return c;
        return null;
    }

    // 파가 오는 쪽이 선수에서 몇 도 벗어났나(0 = 정면파, 90 = 옆파, 180 = 뒷파)
    function _offBow(h) {
        var rel = ((((weather && weather.waveDirection) || 0) - h) % 360 + 360) % 360;
        return rel > 180 ? 360 - rel : rel;
    }
    function _encLabel(h) {
        var off = _offBow(h), ang = Math.round(off);
        if (off < 35) return '정면파 ' + ang + '°';
        if (off > 145) return '뒷파 ' + ang + '°';
        if (off >= 55 && off <= 125) return '옆파 ' + ang + '°';
        return '사파 ' + ang + '°';
    }

    // Douglas 해상 상태 — 파고로
    function _seaState(h) {
        if (h < 1.25) return '3 · 약한 너울';
        if (h < 2.5) return '4 · 약간 거침';
        if (h < 4) return '5 · 거침';
        if (h < 6) return '6 · 매우 거침';
        return '7 · 높은 파도';
    }

    // ── 지구본으로 — 제목 줄과 떨어진 작은 유리 버튼(제목 줄이 레일 쪽으로 길게 뻗지 않게) ──
    function buildBackButton() {
        var b = document.createElement('button');
        b.className = 'rv-back rv-glass';
        b.innerHTML = '<i class="fa-solid fa-arrow-left" aria-hidden="true"></i><span>지구본</span>';
        b.addEventListener('click', function () { if (window.LayoutManager) LayoutManager.closeDedicatedPanel(); });
        return b;
    }

    // ── 제목 줄: 선명 · [한 척 | 모델 비교] · [상세] ──
    function buildTitleBar(ship) {
        var name = (ship && ship.name && ship.name !== 'UNKNOWN') ? _escHtml(ship.name) : ('MMSI ' + (ship && ship.mmsi || '—'));
        var typeKo = SHIP_TYPE_KO[shipType] || '기타';
        var lenTxt = parseFloat(ship && ship.length) ? Math.round(parseFloat(ship.length)) + 'm' : '';
        var sogTxt = sogSignalLost ? '' : shipSpeed.toFixed(1) + ' kn';
        var bar = document.createElement('header');
        bar.className = 'rv-titlebar rv-glass';
        bar.innerHTML =
            '<div class="rv-tb-id">' +
                '<span class="rv-tb-name">' + name + '</span>' +
                '<span class="rv-tb-meta">' + [typeKo, lenTxt, sogTxt].filter(Boolean).join(' · ') + '</span>' +
            '</div>' +
            '<div class="rv-seg" role="group" aria-label="보기">' +
                '<button class="rv-seg-btn active" id="rv-mode-single" aria-pressed="true">한 척</button>' +
                '<button class="rv-seg-btn" id="rv-mode-compare" aria-pressed="false">모델 비교</button>' +
            '</div>' +
            '<div class="rv-compare-opts" id="rv-compare-opts" hidden>' +
                '<div class="rv-seg rv-seg-sm" role="group" aria-label="모델 비교 방식">' +
                    '<button class="rv-seg-btn active" id="rv-view-overlay" aria-pressed="true">겹쳐보기</button>' +
                    '<button class="rv-seg-btn" id="rv-view-split" aria-pressed="false">나눠보기</button>' +
                '</div>' +
                (RollPrediction.isMock ? '<span class="rv-mock-tag">AI 예측 · 준비 중</span>' : '') +
            '</div>' +
            '<button class="rv-tb-btn" id="rv-tb-detail" aria-expanded="false" aria-controls="rv-drawer"><i class="fa-solid fa-circle-info" aria-hidden="true"></i><span>상세</span></button>';
        bar.querySelector('#rv-mode-single').addEventListener('click', function () { setCompareMode(false); });
        bar.querySelector('#rv-mode-compare').addEventListener('click', function () { setCompareMode(true); });
        bar.querySelector('#rv-view-overlay').addEventListener('click', function () { setShipViewMode(true); });
        bar.querySelector('#rv-view-split').addEventListener('click', function () { setShipViewMode(false); });
        bar.querySelector('#rv-tb-detail').addEventListener('click', function () { _setDrawer(!_drawerOpen); });
        return bar;
    }

    // ── 판정 카드 — 화면의 주인공 "이 배가 위험하게 흔들리나" ──
    var SPARK_W = 160, SPARK_H = 44, SPARK_MAX = RollPhysics.MAX_ROLL_DEG;

    function buildVerdictCard() {
        var T = RollRisk.THRESHOLDS, H = SPARK_H, W = SPARK_W;
        var y = function (deg) { return H / 2 - deg / SPARK_MAX * H / 2; };
        var band = function (y1, y2, cls) {
            return '<rect class="' + cls + '" x="0" width="' + W + '" y="' + y1.toFixed(1) + '" height="' + (y2 - y1).toFixed(1) + '"/>';
        };
        var yD = y(T.dangerMaxDeg), yC = y(T.cautionMaxDeg);
        var el = document.createElement('section');
        el.className = 'rv-verdict rv-glass';
        el.id = 'rv-verdict';
        el.dataset.level = 'pending';
        el.setAttribute('aria-label', '횡요 위험 판정');
        el.innerHTML =
            '<span class="rv-v-pill"><i aria-hidden="true"></i><span id="rv-v-level">판정 중</span></span>' +
            '<div class="rv-v-why"><b id="rv-v-reason" aria-live="polite">조건 반영 중…</b><span id="rv-v-sub">조건 반영 중…</span></div>' +
            '<svg class="rv-v-spark" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" role="img" aria-label="최근 90초 횡요 흐름 — 띠는 주의·위험 기준">' +
                band(0, yD, 'rv-sp-danger') + band(H - yD, H, 'rv-sp-danger') +
                band(yD, yC, 'rv-sp-caution') + band(H - yC, H - yD, 'rv-sp-caution') +
                '<line class="rv-sp-zero" x1="0" x2="' + W + '" y1="' + H / 2 + '" y2="' + H / 2 + '"/>' +
                '<polyline class="rv-sp-line" id="rv-v-spark" points=""/>' +
            '</svg>' +
            '<div class="rv-v-roll"><strong id="rv-v-now">0.0°</strong><small id="rv-v-max">—</small></div>';
        return el;
    }

    function _updateVerdict() {
        var el = document.getElementById('rv-verdict');
        if (!el || !_riskWin) return;
        var te = _currentEncounterT();
        var r = RollRisk.judge({ win: _riskWin, naturalT: naturalRollPeriod, encounterT: te });
        var margin = (isFinite(te) && te > 0 && naturalRollPeriod) ? Math.abs(te - naturalRollPeriod) : null;
        var d = RollRisk.describe(r, margin);
        if (el.dataset.level !== d.level) { el.dataset.level = d.level; _txt('rv-v-level', d.pill); }
        _txt('rv-v-reason', d.reason);
        _txt('rv-v-sub', d.sub);
        _txt('rv-v-max', d.max);
        var line = document.getElementById('rv-v-spark');
        if (line) line.setAttribute('points', RollRisk.sparkPoints(_riskWin, SPARK_W, SPARK_H, SPARK_MAX));
    }

    // 판정 창에 물리 모델 횡요를 10 Hz 로 쌓는다. 현재값·비교 라벨은 그때, 판정은 4 Hz.
    function _riskSample(dt, now, roll, pred) {
        if (!_riskWin) return;
        if (_riskResetAt && now >= _riskResetAt) { _riskResetAt = 0; RollRisk.reset(_riskWin); }
        _riskAccum += dt;
        _judgeAccum += dt;
        if (_riskAccum >= TRACE_DT) {
            _riskAccum = 0;
            RollRisk.push(_riskWin, now, roll);
            _txt('rv-v-now', Math.abs(roll).toFixed(1) + '°');
            if (_compare) {
                _txt('rv-real-roll', Math.abs(roll).toFixed(1) + '°');
                _txt('rv-pred-roll', Math.abs(pred).toFixed(1) + '°');
                if (!RollPrediction.isMock) {
                    _txt('rv-cmp-gap', Math.abs(roll - pred).toFixed(1) + '°');
                    _txt('rv-rmse', RollPrediction.computeRMSE(rollHistory, predRollHistory).toFixed(1) + '°');
                }
            }
        }
        if (_judgeAccum >= 0.25) { _judgeAccum = 0; _updateVerdict(); }
    }

    // 조건이 바뀌면 판정 창을 비우고(새 조건의 흔들림만 본다) 공진 분석·조건 패널을 새로 그린다
    function _conditionsChanged() {
        if (_riskWin) RollRisk.reset(_riskWin);
        updateAnalysis();
        _syncConditionsUI();
        _updateVerdict();
    }

    // ── 시뮬레이션 조건 — 오른쪽 상시 패널. 바꾸면 바로 반영(실행 버튼 없음) ──
    function _slider(label, id, min, max, step, note) {
        return '<div class="rv-row"><label for="' + id + '">' + label + (note ? '<small>' + note + '</small>' : '') + '</label>' +
            '<input type="range" id="' + id + '" min="' + min + '" max="' + max + '" step="' + step + '">' +
            '<output id="' + id + '-val" for="' + id + '"></output></div>';
    }

    function buildConditionsPanel() {
        var el = document.createElement('aside');
        el.className = 'rv-cond rv-glass-panel';
        el.id = 'rv-cond';
        // 공진 여유 막대의 위험·주의 구간 — 기준값에서 (CSS 그라디언트·범례 폭이 이 둘을 쓴다)
        el.style.setProperty('--rv-reso-d', (RollRisk.THRESHOLDS.resoDangerS / RESO_SCALE * 100) + '%');
        el.style.setProperty('--rv-reso-c', (RollRisk.THRESHOLDS.resoCautionS / RESO_SCALE * 100) + '%');
        el.setAttribute('aria-label', '시뮬레이션 조건');
        el.innerHTML =
            '<header class="rv-cond-head"><h3>시뮬레이션 조건</h3>' +
                '<button type="button" class="rv-link" id="rv-cond-reset">실제 기상으로 되돌리기</button></header>' +
            '<div class="rv-grp">해상<span id="rv-sea-state"></span></div>' +
            _slider('파고', 'rv-sim-wave', 0.5, 8, 0.1) +
            _slider('주기', 'rv-sim-period', 4, 16, 0.5) +
            '<div class="rv-row rv-row-ro"><span class="rv-row-lab">파향<small>오는 쪽</small></span><span></span><output id="rv-cond-wavedir"></output></div>' +
            '<div class="rv-row rv-row-seg"><span class="rv-row-lab">하늘</span>' +
                '<div class="rv-seg rv-seg-sm rv-sky-seg" role="group" aria-label="하늘">' +
                    '<button type="button" class="rv-seg-btn" data-sky="day">골든</button>' +
                    '<button type="button" class="rv-seg-btn" data-sky="noon">한낮</button>' +
                    '<button type="button" class="rv-seg-btn" data-sky="dusk">황혼</button>' +
                    '<button type="button" class="rv-seg-btn" data-sky="night">야간</button>' +
                '</div></div>' +
            '<div class="rv-grp">운항</div>' +
            _slider('속력', 'rv-sim-speed', 0, 25, 0.5) +
            _slider('침로', 'rv-sim-heading', 0, 180, 1, '파향 대비') +
            '<div class="rv-row rv-row-seg"><span class="rv-row-lab">선회</span>' +
                '<div class="rv-seg rv-seg-sm" role="group" aria-label="선회">' +
                    '<button type="button" class="rv-seg-btn" data-scn="straight">직진</button>' +
                    '<button type="button" class="rv-seg-btn" data-scn="port">좌선회</button>' +
                    '<button type="button" class="rv-seg-btn" data-scn="stbd">우선회</button>' +
                '</div></div>' +
            _slider('타각', 'rv-sim-rudder', 5, 35, 1) +
            '<div class="rv-turn-prog" id="rv-sim-progress" hidden>' +
                '<span><small>상태</small><b id="rv-turn-phase">직진</b></span>' +
                '<span><small>침로</small><b id="rv-turn-heading">000°</b></span>' +
                '<span><small>타각</small><b id="rv-turn-rudder">0°</b></span>' +
                '<i class="rv-turn-bar"><i id="rv-turn-progress-fill"></i></i>' +
            '</div>' +
            '<div class="rv-reso" id="rv-reso" data-level="safe">' +
                '<div class="rv-reso-t"><span>공진 여유<small>조우주기와 고유주기 차</small></span><b id="rv-reso-val">—</b></div>' +
                '<div class="rv-reso-bar"><i id="rv-reso-mark"></i></div>' +
                '<div class="rv-reso-lg"><span>위험 &lt;' + RollRisk.THRESHOLDS.resoDangerS + 's</span><span>주의 &lt;' + RollRisk.THRESHOLDS.resoCautionS + 's</span><span>여유</span></div>' +
            '</div>' +
            '<div class="rv-src"><span>기상 출처</span><span id="rv-src-val"></span></div>' +
            '<button type="button" class="rv-quiet" id="rv-capsize">전복 연출</button>';
        return el;
    }

    function _bindConditions() {
        var apply = _debounce(function (key, v) {
            if (key === 'heading') {
                baseHeading = (((weather.waveDirection || 0) - v) % 360 + 360) % 360;
                _conditionsChanged();
            } else if (key === 'rudder') {
                _turnMaxRudder = v;
                _conditionsChanged();
            } else {
                var o = {}; o[key] = v;
                setScenarioOverride(o);
            }
        }, 150);
        var keys = { 'rv-sim-wave': 'waveHeight', 'rv-sim-period': 'wavePeriod', 'rv-sim-speed': 'shipSpeed', 'rv-sim-heading': 'heading', 'rv-sim-rudder': 'rudder' };
        Object.keys(keys).forEach(function (id) {
            var el = document.getElementById(id);
            if (!el) return;
            el.addEventListener('input', function () {
                var v = parseFloat(el.value);
                _showSlider(el, v);
                apply(keys[id], v);
            });
        });
        var sky = document.querySelector('.rv-sky-seg');
        if (sky) sky.addEventListener('click', function (e) {
            var b = e.target.closest('[data-sky]');
            if (!b) return;
            setSkyMood(b.getAttribute('data-sky'));
            _syncConditionsUI();
        });
        var scn = document.querySelector('#rv-cond [data-scn]');
        if (scn) scn.parentNode.addEventListener('click', function (e) {
            var b = e.target.closest('[data-scn]');
            if (!b) return;
            var k = b.getAttribute('data-scn');
            if (k === 'straight') setTurnScenario(false);
            else {
                var dir = k === 'port' ? -1 : 1;
                if (turnScenarioActive) { turnDirection = dir; _conditionsChanged(); }   // 선회 중 방향만 바꾼다
                else setTurnScenario(true, dir);
            }
        });
        document.getElementById('rv-capsize').addEventListener('click', function () {
            if (_capsize) clearCapsize(); else triggerCapsize(turnDirection || 1, 0);
        });
        document.getElementById('rv-cond-reset').addEventListener('click', function () {
            setTurnScenario(false);
            clearCapsize();
            baseHeading = _realHeading;
            _turnMaxRudder = 35;
            clearScenarioOverride();
        });
    }

    var SLIDER_FMT = {
        'rv-sim-wave': function (v) { return v.toFixed(1) + ' m'; },
        'rv-sim-period': function (v) { return v > 0 ? v.toFixed(1) + ' s' : '정보 없음'; },
        'rv-sim-speed': function (v) { return v.toFixed(1) + ' kn'; },
        'rv-sim-heading': function (v) { return _encLabel((((weather.waveDirection || 0) - v) % 360 + 360) % 360); },
        'rv-sim-rudder': function (v) { return Math.round(v) + '°'; }
    };
    function _showSlider(el, v) {
        var min = parseFloat(el.min), max = parseFloat(el.max);
        el.style.setProperty('--rv-fill', Math.max(0, Math.min(100, (v - min) / (max - min) * 100)) + '%');
        _txt(el.id + '-val', SLIDER_FMT[el.id](v));
    }
    // 값 글자는 시뮬레이션이 실제로 쓰는 값 — 손잡이는 범위 안에서만 움직이지만 0.3 m·3 s 같은 실제값을 4.0 s 로 바꿔 보이지 않는다
    function _setSlider(id, v) {
        var el = document.getElementById(id);
        if (!el || v == null || isNaN(v)) return;
        if (el.matches(':active')) { _showSlider(el, parseFloat(el.value)); return; }   // 끄는 중인 손잡이는 건드리지 않는다
        el.value = v;
        _showSlider(el, v);
    }

    function _isModified() {
        return !!(_scenarioOverride || turnScenarioActive || _capsize ||
            Math.abs(baseHeading - _realHeading) > 0.5 || _turnMaxRudder !== 35);
    }

    // 조건 패널을 지금 상태(사용자·AI 어시스턴트가 바꾼 값 포함)로 맞춘다
    function _syncConditionsUI() {
        if (!weather || !document.getElementById('rv-cond')) return;
        _setSlider('rv-sim-wave', weather.waveHeight);
        _setSlider('rv-sim-period', weather.wavePeriod);
        _setSlider('rv-sim-speed', shipSpeed);
        _setSlider('rv-sim-heading', _offBow(baseHeading));
        _setSlider('rv-sim-rudder', _turnMaxRudder);
        var rud = document.getElementById('rv-sim-rudder');
        if (rud) { rud.disabled = !turnScenarioActive; rud.closest('.rv-row').classList.toggle('rv-off', !turnScenarioActive); }
        _txt('rv-sea-state', _seaState(weather.waveHeight || 0));
        var wd = weather.waveDirection || 0;
        _txt('rv-cond-wavedir', _bearingKo(wd) + ' ' + Math.round(((wd % 360) + 360) % 360) + '°');
        document.querySelectorAll('#rv-cond [data-sky]').forEach(function (b) {
            var on = b.getAttribute('data-sky') === _activeMood;
            b.classList.toggle('active', on); b.setAttribute('aria-pressed', String(on));
        });
        var scnNow = !turnScenarioActive ? 'straight' : (turnDirection < 0 ? 'port' : 'stbd');
        document.querySelectorAll('#rv-cond [data-scn]').forEach(function (b) {
            var on = b.getAttribute('data-scn') === scnNow;
            b.classList.toggle('active', on); b.setAttribute('aria-pressed', String(on));
        });
        var prog = document.getElementById('rv-sim-progress');
        if (prog) prog.hidden = !turnScenarioActive;
        _txt('rv-capsize', _capsize ? '전복 연출 끝내기' : '전복 연출');
        var reset = document.getElementById('rv-cond-reset');
        if (reset) reset.disabled = !_isModified();
        var bw = _baseWeather || {};
        var at = bw.at ? new Date(bw.at * 1000) : null;
        var src = bw.source === 'grid'
            ? 'Open-Meteo 해양' + (at ? ' · ' + ('0' + at.getHours()).slice(-2) + ':' + ('0' + at.getMinutes()).slice(-2) : '')
            : '기상 자료 없음 · 가정값';
        _txt('rv-src-val', src + (_scenarioOverride ? ' · 조건 바꿈' : ''));
    }

    // ── 카메라 시점 — 왼쪽 아래 분절 ──
    function buildCameraSeg() {
        var el = document.createElement('div');
        el.className = 'rv-cams rv-glass rv-seg';
        el.setAttribute('role', 'group');
        el.setAttribute('aria-label', '카메라 시점');
        el.innerHTML = CAM_PRESETS.map(function (p) {
            var on = p.id === 'quarter';
            return '<button type="button" class="rv-seg-btn' + (on ? ' active' : '') + '" data-cam="' + p.id + '" aria-pressed="' + on + '">' + p.label + '</button>';
        }).join('');
        el.addEventListener('click', function (e) {
            var b = e.target.closest('[data-cam]');
            if (b) setCameraView(b.getAttribute('data-cam'));
        });
        return el;
    }

    // 모델 비교 때만 보이는 라벨 — 겹쳐보기는 아래 가운데 한 줄, 나눠보기는 반쪽마다
    function buildCompareLabels() {
        var el = document.createElement('div');
        el.className = 'rv-compare-labels';
        el.innerHTML =
            '<span class="rv-cl rv-cl-real rv-glass"><i aria-hidden="true"></i>물리 모델<b id="rv-real-roll">0.0°</b></span>' +
            '<span class="rv-cl rv-cl-pred rv-glass"><i aria-hidden="true"></i>AI 예측 · 준비 중<b id="rv-pred-roll">0.0°</b></span>' +
            (RollPrediction.isMock ? '' :
                '<span class="rv-cl rv-cl-err rv-glass">오차<b id="rv-cmp-gap">0.0°</b>RMSE<b id="rv-rmse">0.0°</b></span>');
        return el;
    }

    // ── 상세 서랍 — 오른쪽에서 조건 패널 위로. 지금 값 · 큰 트레이스 · 선박/기상/공진 분석 ──
    function buildDrawer(ship) {
        var el = document.createElement('aside');
        el.className = 'rv-drawer rv-glass-panel';
        el.id = 'rv-drawer';
        el.setAttribute('aria-label', '상세');
        el.inert = true;
        el.innerHTML =
            '<header class="rv-drawer-head"><h3>상세</h3>' +
                '<button type="button" class="rv-icon-btn" id="rv-drawer-close" aria-label="상세 닫기"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button></header>' +
            '<div class="rv-drawer-body">' +
                '<div class="roll-viewer-section"><div class="roll-viewer-section-title">지금 (물리 모델)</div>' +
                    '<div class="rv-info-row"><span class="rv-info-label">횡요각</span><span class="rv-info-value" id="rv-live-roll">—</span></div>' +
                    '<div class="rv-info-row"><span class="rv-info-label">종요각</span><span class="rv-info-value" id="rv-live-pitch">—</span></div>' +
                    '<div class="rv-info-row"><span class="rv-info-label">고유 횡요주기</span><span class="rv-info-value" id="rv-live-tn">—</span></div>' +
                    '<div class="rv-info-row"><span class="rv-info-label">조우주기</span><span class="rv-info-value" id="rv-live-te">—</span></div>' +
                    '<div class="rv-info-row"><span class="rv-info-label">횡요 강도</span><span class="rv-info-value" id="rv-live-intensity">—</span></div>' +
                '</div>' +
                '<div class="rv-drawer-trace"></div>' +
                '<p class="rv-credit" id="rv-credit" hidden></p>' +
            '</div>';
        var body = el.querySelector('.rv-drawer-body');
        body.querySelector('.rv-drawer-trace').appendChild(buildTraceRibbon());
        body.insertBefore(buildInfoPanel(ship), body.querySelector('#rv-credit'));
        el.querySelector('#rv-drawer-close').addEventListener('click', function () { _setDrawer(false); });
        return el;
    }

    function _setDrawer(open) {
        _drawerOpen = !!open;
        var el = document.getElementById('rv-drawer');
        if (!el) return;
        el.classList.toggle('rv-drawer-open', _drawerOpen);
        el.inert = !_drawerOpen;
        var btn = document.getElementById('rv-tb-detail');
        if (btn) { btn.classList.toggle('active', _drawerOpen); btn.setAttribute('aria-expanded', String(_drawerOpen)); }
        traceCollapsed = !_drawerOpen;
        if (_drawerOpen) {
            var cr = document.getElementById('rv-credit');
            if (cr) {
                cr.hidden = !_modelCredit;
                if (_modelCredit) cr.textContent = '3D 모델: ' + _modelCredit.title + ' — ' + _modelCredit.author + ' (' + _modelCredit.license + ')';
            }
            _traceResize();
            if (traceLastNow) _traceDraw(traceLastNow);
            updateAnalysis();
        }
    }

    function animateCameraToPreset(targetPos) {
        if (!camera || cameraAnimating) { introCamPos = targetPos; return; }
        var elapsed = (performance.now() - clockStart) / 1000;
        // 프리셋은 선체 기준 — 배가 돌아가 있어도 '선미 3/4'가 진짜 선미 쪽을 잡는다
        var o = _presetOffset(targetPos);
        camPresetAnim = {
            fromPos: { x: camera.position.x, y: camera.position.y, z: camera.position.z },
            toPos: { x: shipWorldPos.x + o.x, y: o.y, z: shipWorldPos.z + o.z },
            fromTarget: controls ? { x: controls.target.x, y: controls.target.y, z: controls.target.z } : { x: 0, y: 2, z: 0 },
            toTarget: { x: shipWorldPos.x, y: 2, z: shipWorldPos.z },
            start: elapsed,
            duration: 1.0
        };
    }

    // 시점 분절과 AI 어시스턴트(llm_tools: bow|stern|beam|top)가 같이 쓴다. 'stern'·선미 → 선미 3/4.
    function setCameraView(view) {
        if (!view) return false;
        var key = String(view).trim().toLowerCase();
        var ALIAS = {
            '선수': 'bow', '선두': 'bow', '뱃머리': 'bow', '정면': 'bow', 'front': 'bow', 'bow': 'bow',
            '선미': 'quarter', '선미 3/4': 'quarter', '후미': 'quarter', '뒤': 'quarter', 'back': 'quarter',
            'rear': 'quarter', 'aft': 'quarter', 'stern': 'quarter', 'quarter': 'quarter',
            '측면': 'beam', '옆': 'beam', 'side': 'beam', 'beam': 'beam',
            '탑': 'top', '탑뷰': 'top', '위': 'top', '상단': 'top', 'top': 'top'
        };
        var id = ALIAS[key] || key;
        var preset = CAM_PRESETS.filter(function (p) { return p.id === id; })[0];
        if (!preset) return false;
        animateCameraToPreset(preset.pos);
        document.querySelectorAll('.rv-cams [data-cam]').forEach(function (b) {
            var on = b.getAttribute('data-cam') === id;
            b.classList.toggle('active', on); b.setAttribute('aria-pressed', String(on));
        });
        return true;
    }

    function updateCameraPresetAnim(elapsed) {
        if (!camPresetAnim) return;
        var t = Math.min((elapsed - camPresetAnim.start) / camPresetAnim.duration, 1);
        var e = easeOutCubic(t);

        var fp = camPresetAnim.fromPos, tp = camPresetAnim.toPos;
        var ft = camPresetAnim.fromTarget, tt = camPresetAnim.toTarget;

        camera.position.set(
            fp.x + (tp.x - fp.x) * e,
            fp.y + (tp.y - fp.y) * e,
            fp.z + (tp.z - fp.z) * e
        );

        if (controls) {
            controls.target.set(
                ft.x + (tt.x - ft.x) * e,
                ft.y + (tt.y - ft.y) * e,
                ft.z + (tt.z - ft.z) * e
            );
        }

        camera.lookAt(
            ft.x + (tt.x - ft.x) * e,
            ft.y + (tt.y - ft.y) * e,
            ft.z + (tt.z - ft.z) * e
        );

        if (t >= 1) {
            camPresetAnim = null;
            _camHeadingSynced = false;   // 추종 재개 시 현재 침로로 스냅(오비트 점프 방지)
            if (controls) controls.update();
        }
    }

    function setTurnScenario(active, direction) {
        // direction: 1 = locked starboard, -1 = locked port, 0/undefined = alternate each cycle
        turnScenarioActive = !!active;
        if (turnScenarioActive) {
            // Skip the 8-second 'straight' lead-in — when a user explicitly asks for
            // a turn, they expect to see the ship turning immediately.
            turnElapsed = TURN_TIMING.straight;
            turnPhase = 'entering';
            turnHeading = 0;
            shipWorldPos = { x: 0, z: 0 };
            camFollow = { x: 0, z: 0 };
            turnDirection = (direction === 1 || direction === -1) ? direction : 0;
        } else {
            if (controls) {
                controls.target.set(shipWorldPos.x, 2, shipWorldPos.z);
                controls.enabled = true;
            }
            turnHeading = 0;
            camFollowHeading = 0;
            _camHeadingSynced = false;   // 침로가 baseHeading로 복귀 → 카메라 재동기화(점프 방지)
        }
        _conditionsChanged();
    }

    // Returns { headingDelta, rollMultiplier, rudderAngle, phaseName }
    function computeTurnState(dt) {
        if (!turnScenarioActive) return { headingDelta: 0, rollMultiplier: 1, rudderAngle: 0, phaseName: '직진' };
        // Capsized ship has no rudder authority — freeze heading once the capsize
        // is *armed* (i.e. the pre-roll delay has elapsed and the ship is actually
        // rolling over). During the delay the turn continues normally.
        if (_capsize && _capsize.armed) return { headingDelta: 0, rollMultiplier: 0, rudderAngle: 0, phaseName: '제어 상실' };

        turnElapsed += dt;
        var cycleTime = turnElapsed % TURN_TOTAL;

        var headingRate = 0;   // degrees per second
        var rollMult = 1;
        var rudder = 0;
        var phaseName = '직진';
        var maxTurnRate = 5 * (_turnMaxRudder / 35);   // 타각에 비례한 선회율 (deg/s)

        if (cycleTime < TURN_TIMING.straight) {
            // Straight ahead
            turnPhase = 'straight';
            phaseName = '직진';
            headingRate = 0;
            rudder = 0;
            rollMult = 1;
        } else if (cycleTime < TURN_TIMING.straight + TURN_TIMING.entering) {
            // Entering turn — rudder increasing, roll building
            turnPhase = 'entering';
            phaseName = '선회 진입';
            var t = (cycleTime - TURN_TIMING.straight) / TURN_TIMING.entering;
            var ease = t * t; // ease-in
            headingRate = maxTurnRate * ease;
            rudder = _turnMaxRudder * ease;
            rollMult = 1 + (TURN_ROLL_MULT[shipType] - 1) * ease;
        } else if (cycleTime < TURN_TIMING.straight + TURN_TIMING.entering + TURN_TIMING.turning) {
            // Full turn — max roll
            turnPhase = 'turning';
            phaseName = '선회 중';
            headingRate = maxTurnRate;
            rudder = _turnMaxRudder;
            rollMult = TURN_ROLL_MULT[shipType];
        } else {
            // Exiting turn — rudder decreasing, roll settling
            turnPhase = 'exiting';
            phaseName = '선회 탈출';
            var tExit = (cycleTime - TURN_TIMING.straight - TURN_TIMING.entering - TURN_TIMING.turning) / TURN_TIMING.exiting;
            var easeOut = 1 - tExit * tExit; // ease-out
            headingRate = maxTurnRate * easeOut;
            rudder = _turnMaxRudder * easeOut;
            rollMult = 1 + (TURN_ROLL_MULT[shipType] - 1) * easeOut;
        }

        // Direction: locked (turnDirection ±1) or alternating each cycle (turnDirection 0)
        var dir;
        if (turnDirection === 1 || turnDirection === -1) {
            dir = turnDirection;
        } else {
            var cycleIndex = Math.floor(turnElapsed / TURN_TOTAL);
            dir = (cycleIndex % 2 === 0) ? 1 : -1;
        }

        // 우현(dir=+1) 타각 → 우회전. Three.js rotation.y 증가는 반시계(좌)라 부호를 뒤집는다.
        turnHeading -= headingRate * dir * dt;
        // Normalize heading 0-360
        turnHeading = ((turnHeading % 360) + 360) % 360;

        // Update HUD
        var phaseEl = document.getElementById('rv-turn-phase');
        var headingEl = document.getElementById('rv-turn-heading');
        var rudderEl = document.getElementById('rv-turn-rudder');
        var progressFill = document.getElementById('rv-turn-progress-fill');

        if (phaseEl) {
            phaseEl.textContent = phaseName;
            phaseEl.classList.toggle('rv-turning', turnPhase === 'turning');
        }
        if (headingEl) {
            // 표시용 컴퍼스 침로 — 회전 로직(turnHeading=rotation.y)은 그대로 두고 숫자만 보정.
            // 정지 시 baseHeading, 우현(starboard) 선회 시 증가, 좌현 시 감소하도록 부호 반전.
            var _compass = (Math.round((baseHeading - turnHeading) % 360 + 360) % 360);
            headingEl.textContent = ('00' + _compass).slice(-3) + '°';
        }
        if (rudderEl) rudderEl.textContent = (rudder > 0.5 ? (dir > 0 ? 'S' : 'P') + Math.round(rudder) + '°' : '0°');
        if (progressFill) progressFill.style.width = ((cycleTime / TURN_TOTAL) * 100) + '%';

        return {
            headingDelta: -headingRate * dir * dt,
            rollMultiplier: rollMult,
            rudderAngle: rudder * dir,
            phaseName: phaseName
        };
    }

    // (bow wave removed — looked too artificial)

    // ── Cloud group for animation ──
    var cloudGroup = null;

    // ── Ship model helpers ──
    var shipEnvMap = null;

    // ── GLTF model loader with fallback ──
    function loadGltfModel(url, targetLen, callback) {
        var THREE = window.THREE;
        if (!THREE.GLTFLoader) {
            callback(null);
            return;
        }
        if (gltfModelCache[url]) {
            callback(gltfModelCache[url].clone());
            return;
        }

        if (!gltfLoader) {
            gltfLoader = new THREE.GLTFLoader();
        }

        gltfLoader.load(
            url,
            function (gltf) {
                var model = gltf.scene;

                // Wrap in a container group for clean transform
                var container = new THREE.Group();
                container.add(model);

                // Orient FIRST so the bounding box below reflects the final pose —
                // rotating after centering shifts the model off the roll pivot.
                var box = new THREE.Box3().setFromObject(container);
                var size = new THREE.Vector3();
                box.getSize(size);
                if (size.z > size.x * 1.3) {
                    model.rotation.y = Math.PI / 2;
                }

                // 선체 길이(x)를 코드 모형과 같게 맞춘다
                box.setFromObject(container);
                box.getSize(size);
                model.scale.setScalar(targetLen / size.x);

                // Recompute after scale, center horizontally, and sink the hull so
                // the waterline actually cuts it (group origin is the roll pivot)
                box.setFromObject(container);
                box.getSize(size);
                var center = new THREE.Vector3();
                box.getCenter(center);
                model.position.x -= center.x;
                model.position.z -= center.z;
                model.position.y -= box.min.y + size.y * 0.18;

                // Enable shadows and apply envMap
                container.traverse(function (child) {
                    if (child.isMesh) {
                        child.castShadow = true;
                        child.receiveShadow = true;
                        if (child.material && shipEnvMap) {
                            child.material.envMap = shipEnvMap;
                            child.material.envMapIntensity = 0.4;
                            child.material.needsUpdate = true;
                        }
                    }
                });

                gltfModelCache[url] = container;
                callback(container.clone());
            },
            undefined,
            function (err) {
                console.warn('GLTF load failed for ' + url + ':', err);
                callback(null);
            }
        );
    }

    function buildShipEnvMap() {
        var THREE = window.THREE;
        // Simple gradient cubemap for subtle reflections
        var size = 64;
        var faces = [];
        for (var f = 0; f < 6; f++) {
            var canvas = document.createElement('canvas');
            canvas.width = size; canvas.height = size;
            var ctx = canvas.getContext('2d');
            var grad = ctx.createLinearGradient(0, 0, 0, size);
            grad.addColorStop(0, '#4a6fa5');
            grad.addColorStop(0.5, '#1a2a3a');
            grad.addColorStop(1, '#0a1520');
            ctx.fillStyle = grad;
            ctx.fillRect(0, 0, size, size);
            faces.push(canvas);
        }
        var cubeTexture = new THREE.CubeTexture(faces);
        cubeTexture.needsUpdate = true;
        shipEnvMap = cubeTexture;
    }

    function buildSpray() {
        // 뱃머리 물보라·슬램 스프레이 비활성화 — 흰 포말이 인위적으로 보여 사용자 요청으로 제거.
        // sprayPoints를 만들지 않으면 호출부(if(sprayPoints))와 animateSpray가 자동으로 스킵된다.
        // 되살리려면 이 return 한 줄만 지우면 됨.
        return;
        var THREE = window.THREE;
        var geometry = new THREE.BufferGeometry();
        var positions = new Float32Array(SPRAY_COUNT * 3);
        sprayVelocities = [];
        for (var i = 0; i < SPRAY_COUNT; i++) {
            positions[i * 3] = 0; positions[i * 3 + 1] = -2; positions[i * 3 + 2] = 0;  // 처음엔 수면 아래(숨김)
            sprayVelocities.push({ vx: 0, vy: 0, vz: 0, life: Math.random() * 1.2, maxLife: 0.5 + Math.random() * 0.6 });
        }
        geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        var material = new THREE.PointsMaterial({
            color: 0xeef4fb,         // 흰 포말
            size: 1.2,
            transparent: true,
            opacity: 0.0,
            blending: THREE.NormalBlending,
            depthWrite: false,
            sizeAttenuation: true
        });
        sprayPoints = new THREE.Points(geometry, material);
        sprayPoints.frustumCulled = false;   // 선체에 부착되어 항상 보이도록
        scene.add(sprayPoints);
    }

    // ── buildContactShadow() — 수면 위 옅은 타원 그림자. 선체 아래에 깔려 '물에 얹힌' 접지감을 준다. ──
    function buildContactShadow() {
        var THREE = window.THREE;
        var cv = document.createElement('canvas'); cv.width = cv.height = 128;
        var c = cv.getContext('2d');
        var g = c.createRadialGradient(64, 64, 4, 64, 64, 64);
        g.addColorStop(0, 'rgba(0,20,30,0.55)');
        g.addColorStop(0.5, 'rgba(0,15,25,0.26)');
        g.addColorStop(1, 'rgba(0,10,20,0)');
        c.fillStyle = g; c.fillRect(0, 0, 128, 128);
        var tex = new THREE.CanvasTexture(cv);
        var mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, opacity: 0.6 });
        var plane = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
        plane.rotation.x = -Math.PI / 2;
        plane.scale.set(22, 8, 1);          // 로컬 x=선수미 길이(→heading 0에서 +X), y=빔
        var grp = new THREE.Group();
        grp.add(plane);
        grp.renderOrder = 1;
        grp.frustumCulled = false;
        _contactShadow = grp;
        scene.add(grp);
    }

    // ── animateSpray(dt, heading, bowFoam, slam) — 뱃머리 포말 ──
    //  bowFoam: 속도 기반 상시 선수파(0~1), slam: 마루에 처박힐 때 물보라 버스트(0~1).
    //  입자는 선체-로컬 좌표(sprayPoints는 호출부에서 shipWorldPos에 부착). 중력으로 낙하.
    function animateSpray(dt, headingRad, bowFoam, slam) {
        if (!sprayPoints) return;
        var pos = sprayPoints.geometry.attributes.position;
        var fwdX = Math.cos(headingRad), fwdZ = -Math.sin(headingRad);
        var sideX = Math.sin(headingRad), sideZ = Math.cos(headingRad);
        var bowDist = 8.5;            // 뱃머리까지 거리(선체-로컬)
        var active = Math.max(bowFoam, slam);
        var GRAV = 7.0;

        for (var i = 0; i < SPRAY_COUNT; i++) {
            var v = sprayVelocities[i];
            v.life += dt;

            if (v.life >= v.maxLife) {
                if (active < 0.03) {
                    // 정지/표류 — 입자를 수면 아래로 치워 보이지 않게
                    pos.setXYZ(i, 0, -2, 0);
                    v.vx = v.vy = v.vz = 0; v.maxLife = 0.8 + Math.random() * 0.6; v.life = 0;
                    continue;
                }
                var burst = slam > 0.05 && Math.random() < (0.25 + slam * 0.65);
                var amp = burst ? (0.8 + slam * 1.0) : (0.15 + bowFoam * 0.5);
                var lateral = Math.random() * 2 - 1;                          // -1(좌) ~ +1(우)
                var along = bowDist + (Math.random() - 0.5) * 4;
                var beamOff = lateral * (1.6 + Math.abs(lateral) * 2.2);      // 가장자리일수록 넓게 → V 콧수염
                pos.setXYZ(i,
                    fwdX * along + sideX * beamOff,
                    0.1 + Math.random() * 0.2,
                    fwdZ * along + sideZ * beamOff);
                v.vx = sideX * lateral * (0.7 + amp * 0.9) + fwdX * (0.2 + amp * 0.5);
                v.vz = sideZ * lateral * (0.7 + amp * 0.9) + fwdZ * (0.2 + amp * 0.5);
                v.vy = burst ? (1.1 + slam * 2.4 + Math.random() * 0.8) : (0.25 + bowFoam * 0.8 + Math.random() * 0.3);
                v.maxLife = burst ? (0.5 + Math.random() * 0.6) : (0.4 + Math.random() * 0.6);
                v.life = 0;
                continue;
            }

            v.vy -= GRAV * dt;   // 중력 — 솟구쳤다 떨어진다
            var x = pos.getX(i) + v.vx * dt;
            var y = pos.getY(i) + v.vy * dt;
            var z = pos.getZ(i) + v.vz * dt;
            if (y < 0) { v.life = v.maxLife; y = 0; }   // 수면 도달 → 재활용
            pos.setXYZ(i, x, y, z);
        }

        sprayPoints.material.opacity = Math.min(0.75, 0.12 + active * 0.6);
        sprayPoints.material.size = 0.9 + slam * 1.3 + bowFoam * 0.4;
        pos.needsUpdate = true;
    }

    // Visual swell floor — a dead-calm sea (waveHeight ≈ 0) renders as a flat mirror
    // that just blows out the sky. The reference always carries gentle swell, so for
    // the *visual* wave field we floor the height; physics/labels still use real data.
    // 기상 자료(Open-Meteo)의 파향은 파가 '오는 쪽', 장면의 Gerstner 파는 waveDirection 쪽으로 '나아간다' — 180° 돌려 넣는다.
    function _visualWeather() {
        return Object.assign({}, weather, {
            waveDirection: ((weather.waveDirection || 0) + 180) % 360,
            waveHeight: Math.max(weather.waveHeight || 0, 0.8)
        });
    }

    // ── buildWater() — Three.js Water shader with reflection/refraction ──
    function buildWater() {
        var THREE = window.THREE;

        var waterGeometry = new THREE.PlaneGeometry(2000, 2000, 200, 200);
        // 같은 꼭짓점 수로 배 둘레를 촘촘히(간격 10 → 1.2 단위) — 실제 축척에서 큰 배일수록 파장이 장면에서 짧아져
        // 균등 격자로는 파도가 안 그려지고(CPU 는 해석식이라) 배만 보이지 않는 너울을 탄다.
        var wp = waterGeometry.attributes.position;
        for (var vi = 0; vi < wp.count; vi++) {
            wp.setX(vi, RollPhysics.gradeCoord(wp.getX(vi), 1000));
            wp.setY(vi, RollPhysics.gradeCoord(wp.getY(vi), 1000));
        }
        waterGeometry.computeBoundingSphere();

        var loader = new THREE.TextureLoader();
        waterNormals = loader.load(
            'https://raw.githubusercontent.com/mrdoob/three.js/r137/examples/textures/waternormals.jpg',
            function (texture) {
                texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
                // 타일링 완화 — 원거리에서 노멀맵 패턴이 규칙적으로 반복·반짝이는 걸
                // mipmap + anisotropy로 흐려 자연스럽게 섞는다(반복감의 주원인 제거).
                texture.minFilter = THREE.LinearMipmapLinearFilter;
                texture.magFilter = THREE.LinearFilter;
                texture.generateMipmaps = true;
                if (renderer && renderer.capabilities && renderer.capabilities.getMaxAnisotropy) {
                    texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
                }
                texture.needsUpdate = true;
            }
        );

        var tod = getActiveTod();
        var pal = SKY_PALETTES[tod];
        // ponytail: Water 가 반사 렌더타깃을 클로저에 숨겨서, 만드는 순간만 생성자를 감싸 붙잡는다(품질 단계 2 의 setSize 용).
        // three 를 올리면 Water 가 renderTarget 을 내놓는지 먼저 확인.
        var _RT = THREE.WebGLRenderTarget;
        THREE.WebGLRenderTarget = function (w, h, o) { _waterRT = new _RT(w, h, o); return _waterRT; };
        try {
        waterMesh = new THREE.Water(waterGeometry, {
            // 512 — reference resolution; sharper sky reflection / sun glint than 256.
            textureWidth: 512,
            textureHeight: 512,
            waterNormals: waterNormals,
            sunDirection: (sunPosition ? sunPosition.clone().normalize() : new THREE.Vector3(0.7, 0.5, 0.3).normalize()),
            // day 글린트를 순백(0xffffff)에서 살짝 웜화이트로 — 블로운된 하이라이트가
            // '금속 반사'처럼 읽히던 걸 누그러뜨린다.
            sunColor: (tod === 'day') ? 0xfff0e0 : pal.sunColor,
            waterColor: pal.waterColor,
            // floor 3.0→2.2 — 잔잔한 바다에서 정반사 왜곡(번들거림)을 줄여 덜 인위적으로.
            distortionScale: Math.max((weather.waveHeight || 0) * 1.5, 2.2),
            fog: scene.fog !== undefined
        });
        } finally { THREE.WebGLRenderTarget = _RT; }

        waterMesh.rotation.x = -Math.PI / 2;
        waterMesh.position.y = 0;
        if (waterMesh.material) waterMesh.material.side = THREE.DoubleSide;   // 수중에서 수면을 밑에서도 보이게
        scene.add(waterMesh);

        // ── Gerstner displacement injection ──
        // Reuse THREE.Water's reflection/refraction; patch its vertex shader to
        // displace vertices. Ship heave samples the same wave field (heightAt).
        _waves = _buildWaves();
        _waterPatched = false;
        if (window.Gerstner) {
            try {
                var wmat = waterMesh.material;
                var vs = wmat.vertexShader;
                if (vs.indexOf('gerstnerDisplace') === -1) {
                    vs = vs.replace(
                        'uniform float time;',
                        'uniform float time;\nvarying vec3 vGerstnerNormal;\nvarying float vCrest;\nuniform float uAmpSum;\n' + Gerstner.GLSL_SNIPPET
                    );
                    vs = vs.replace(
                        'void main() {',
                        'void main() {\n\tvec3 gDisp = gerstnerDisplace( position.xy );\n\tvec3 gPos = position + gDisp;\n\tvGerstnerNormal = gerstnerNormal( position.xy );\n\tvCrest = uAmpSum > 0.0 ? clamp( gDisp.z / uAmpSum, -1.0, 1.0 ) : 0.0;'
                    );
                    vs = vs.replace('modelMatrix * vec4( position, 1.0 )', 'modelMatrix * vec4( gPos, 1.0 )');
                    vs = vs.replace('modelViewMatrix * vec4( position, 1.0 )', 'modelViewMatrix * vec4( gPos, 1.0 )');
                    wmat.vertexShader = vs;

                    // ── Analytic normals — light follows the real wave shape ──
                    // Replace the flat normal-map surfaceNormal with the exact Gerstner
                    // normal, keeping a fraction of texture ripple for fine sparkle.
                    var fsh = wmat.fragmentShader;
                    fsh = fsh.replace(
                        'varying vec4 worldPosition;',
                        'varying vec4 worldPosition;\nvarying vec3 vGerstnerNormal;\nuniform float uCrestTilt;\nvarying float vCrest;\nuniform float uFoam;'
                    );
                    fsh = fsh.replace(
                        'vec3 surfaceNormal = normalize( noise.xzy * vec3( 1.5, 1.0, 1.5 ) );',
                        'vec3 detailN = normalize( noise.xzy * vec3( 1.2, 1.0, 1.2 ) );\n\tvec3 surfaceNormal = normalize( detailN + vec3( vGerstnerNormal.x, 0.0, vGerstnerNormal.z ) * uCrestTilt );'
                    );
                    // 흰 물마루 — 마루 높이(vCrest) 상위 구간에만, 양은 파 경사 비례(RollPhysics.foamAmount → uFoam).
                    // 잔잔하면 uFoam=0 이라 거품이 전혀 없다. 잔물결 노이즈로 가장자리를 깨서 띠처럼 보이지 않게.
                    fsh = fsh.replace(
                        'gl_FragColor = vec4( outgoingLight, alpha );',
                        'float foamMask = smoothstep( 0.35, 0.8, vCrest ) * uFoam * ( 0.55 + 0.45 * detailN.y );\n\toutgoingLight = mix( outgoingLight, vec3( 0.86, 0.90, 0.93 ), clamp( foamMask, 0.0, 0.85 ) );\n\tgl_FragColor = vec4( outgoingLight, alpha );'
                    );
                    // rf0은 레퍼런스(water.png)와 동일하게 THREE.Water 기본값 0.3 유지.
                    // (0.16으로 낮췄더니 정면 반사가 줄어 물이 어둡고 초록끼가 돌았다 → 되돌림)
                    wmat.fragmentShader = fsh;

                    var dirArr = [], parArr = [];
                    for (var wi = 0; wi < Gerstner.MAX_WAVES; wi++) {
                        dirArr.push(new THREE.Vector2());
                        parArr.push(new THREE.Vector4());
                    }
                    wmat.uniforms.uTime = { value: 0 };
                    wmat.uniforms.uWaveCount = { value: 0 };
                    wmat.uniforms.uWaveDir = { value: dirArr };
                    wmat.uniforms.uWaveParams = { value: parArr };
                    wmat.uniforms.uCrestTilt = { value: 0.6 };
                    wmat.uniforms.uAmpSum = { value: 0 };
                    wmat.uniforms.uFoam = { value: 0 };   // 0.85→0.6 — 정반사 과장(은박지 번들거림) 완화로 덜 인위적
                    wmat.needsUpdate = true;
                    _waterPatched = true;
                    _applyWavesToWater();
                }
            } catch (e) {
                console.warn('[roll-viewer] Gerstner water patch failed, using flat water:', e);
                _waterPatched = false;
            }
        }
    }

    // Push current _waves into the patched Water shader uniforms.
    function _applyWavesToWater() {
        if (!_waterPatched || !waterMesh || !waterMesh.material) return;
        if (!window.Gerstner) return;
        var u = waterMesh.material.uniforms;
        if (!u || !u.uWaveDir) return;
        var max = Gerstner.MAX_WAVES;
        for (var i = 0; i < max; i++) {
            var w = _waves[i];
            if (w) {
                u.uWaveDir.value[i].set(w.dirX, w.dirY);
                u.uWaveParams.value[i].set(w.k, w.A, w.omega, w.Q);
            } else {
                u.uWaveDir.value[i].set(0, 0);
                u.uWaveParams.value[i].set(0, 0, 0, 0);
            }
        }
        u.uWaveCount.value = Math.min(_waves.length, max);
        var ampSum = 0;
        for (var j = 0; j < _waves.length && j < max; j++) ampSum += _waves[j].A;
        if (u.uAmpSum) u.uAmpSum.value = ampSum;
        if (u.uFoam) u.uFoam.value = _qTier >= 4 ? 0 : _foamAmount();   // 품질 단계 4 — 물마루 끔
    }

    // 물마루 양 — 실제 파고(m)와 실제 파장(m, 심해 분산) 기준이라 축척과 무관
    function _foamAmount() {
        var vw = _visualWeather();
        var T = (vw && vw.wavePeriod) || 8;
        return RollPhysics.foamAmount((vw && vw.waveHeight) || 0, 9.81 * T * T / (2 * Math.PI));
    }

    // ── setSkyMood(mood) — live switch the sky/sun/water/lights to a preset ──
    // Driven by the 시뮬레이션 패널 → 하늘 segmented control. 'day'(골든) is the default.
    // Sky/clouds/sun are cheap so we rebuild them; the stateful Water is updated in place.
    function setSkyMood(mood) {
        if (!scene) return;
        if (!SKY_PALETTES[mood]) return;
        if (mood === _activeMood && skyGroup) return;   // no-op if already active
        _activeMood = mood;

        _disposeSkyVisuals();
        buildSky();    // rebuilds skyGroup + fog + exposure + PMREM env (reads getActiveTod)
        buildSun();    // disc only for the night dome; skips when Sky shader is active

        _applyMoodToWater();
        _applyMoodToLights();
        _refreshNavLights();
        _applyMoodToShipEmissive();
    }

    // Remove + dispose the current sky dome, clouds and sun disc before a rebuild.
    function _disposeSkyVisuals() {
        [skyGroup, cloudGroup].forEach(function (g) {
            if (!g) return;
            scene.remove(g);
            g.traverse(function (o) {
                if (o.geometry) o.geometry.dispose();
                if (o.material) {
                    if (o.material.map) o.material.map.dispose();
                    o.material.dispose();
                }
            });
        });
        skyGroup = null; skyMesh = null;
        cloudGroup = null; _cloudSprites = [];
        sunMesh = null;   // was a child of skyGroup, disposed above
    }

    // Retint the existing Water shader for the active mood (no rebuild — keeps the mirror).
    function _applyMoodToWater() {
        if (!waterMesh || !waterMesh.material || !waterMesh.material.uniforms) return;
        var mood = getActiveTod();
        var pal = SKY_PALETTES[mood];
        var u = waterMesh.material.uniforms;
        if (u['waterColor']) u['waterColor'].value.setHex(pal.waterColor);
        if (u['sunColor']) u['sunColor'].value.setHex(mood === 'day' ? 0xfff0e0 : (mood === 'noon' ? 0xffffff : pal.sunColor));
        if (u['sunDirection'] && sunPosition) u['sunDirection'].value.copy(sunPosition).normalize();
        if (u['distortionScale']) u['distortionScale'].value = Math.max((weather.waveHeight || 0) * 1.5, 2.2);
    }

    // Retune the scene lights (which light the ship) to the active mood.
    function _applyMoodToLights() {
        var mood = getActiveTod();
        var pal = SKY_PALETTES[mood];
        var wxMod = getWeatherModifiers();
        if (mainDirLight) {
            mainDirLight.color.setHex(pal.sunColor);
            mainDirLight.intensity = pal.sunIntensity * wxMod.sunIntensity;
            if (sunPosition) mainDirLight.position.copy(sunPosition).multiplyScalar(50);
        }
        if (_fillLight) _fillLight.intensity = (mood === 'night') ? 0.2 : 0.5;
        if (_ambLight) _ambLight.intensity = (mood === 'night') ? 0.3 : 0.8;
        if (_hemiLight) {
            _hemiLight.color.setHex(pal.fog);
            _hemiLight.groundColor.setHex(pal.waterColor);
            _hemiLight.intensity = (mood === 'night') ? 0.25 : 0.5;
        }
    }

    // Rebuild the ship's COLREG nav lights for the active mood (off at 골든/한낮).
    function _refreshNavLights() {
        if (!shipGroup) return;
        for (var i = 0; i < navLights.length; i++) {
            var n = navLights[i];
            [n.light, n.bulb, n.sprite].forEach(function (o) {
                if (!o) return;
                if (o.parent) o.parent.remove(o);
                if (o.geometry) o.geometry.dispose();
                if (o.material) o.material.dispose();
            });
        }
        navLights = [];
        buildNavLights(shipType);   // skips entirely for day/noon
    }

    // Lit windows/superstructure should glow only at dusk/night — dimmed in daylight,
    // otherwise a 한낮 ship looks like every cabin light is on at midday.
    function _applyMoodToShipEmissive() {
        var mood = getActiveTod();
        var factor = (mood === 'night') ? 1.0 : (mood === 'dusk' || mood === 'dawn') ? 0.55 : 0.0;
        [shipGroup, shipGroupPred].forEach(function (g) {
            if (!g) return;
            g.traverse(function (o) {
                if (!o.isMesh || !o.material || !o.material.emissive) return;
                var m = o.material;
                if (m.userData._baseEmis === undefined) {
                    m.userData._baseEmis = (m.emissiveIntensity != null) ? m.emissiveIntensity : 1;
                }
                m.emissiveIntensity = m.userData._baseEmis * factor;
            });
        });
    }

    // ── 수중 모드 토글 — 수면 아래로 내려가면 청록 fog + 화면 틴트로 잠수 뷰 ──
    function _setUnderwater(on) {
        if (on === _underwater) return;
        _underwater = on;
        if (on) {
            if (scene && scene.fog) {
                _savedFog = { color: scene.fog.color.getHex(), density: scene.fog.density };
                scene.fog.color.setHex(0x0a3f4f);
                scene.fog.density = 0.05;          // 깊이감 있는 청록 탁도
            }
            if (_underwaterTintEl) _underwaterTintEl.classList.add('rv-underwater-on');
        } else {
            if (scene && scene.fog && _savedFog) {
                scene.fog.color.setHex(_savedFog.color);
                scene.fog.density = _savedFog.density;
            }
            _savedFog = null;
            if (_underwaterTintEl) _underwaterTintEl.classList.remove('rv-underwater-on');
        }
    }

    // ── animateWater(time) — update Water shader uniforms ──
    function animateWater(time) {
        if (!waterMesh || !waterMesh.material || !waterMesh.material.uniforms) return;
        var speed = 0.8 / Math.max(weather.wavePeriod || 8, 1);
        waterMesh.material.uniforms['time'].value = time * speed;
    }

    function _buildWaves() {
        return window.Gerstner ? RollPhysics.scaleWaves(Gerstner.buildWaves(_visualWeather()), _sceneScale) : [];
    }

    // 코드 모형마다 원래 길이가 달라(어선 ~16, 유조선 ~32) — 선체 길이를 SHIP_SCENE_LEN 으로 맞춘다
    function _normalizeShipLength(group) {
        var THREE = window.THREE;
        var box = new THREE.Box3().setFromObject(group);
        var len = box.max.x - box.min.x;
        _hullScale = (len > 0 && isFinite(len)) ? SHIP_SCENE_LEN / len : 1;
        group.scale.setScalar(_hullScale);
    }

    function _loadCredits(cb) {
        if (_shipCredits) return cb(_shipCredits);
        fetch('models/ships/credits.json')
            .then(function (r) { return r.ok ? r.json() : {}; })
            .catch(function () { return {}; })
            .then(function (c) { _shipCredits = c || {}; cb(_shipCredits); });
    }

    // 예측 선박은 실제 선박의 복제 — 모형이 바뀌면 다시 복제해 고스트로 만든다
    function _clonePredShip() {
        if (shipGroupPred) scene.remove(shipGroupPred);
        shipGroupPred = shipGroup.clone(true);
        shipGroupPred.rotation.order = 'YXZ';   // clone이 상속하지만 명시 (yaw 최외곽 고정)
        scene.add(shipGroupPred);
        _predGhostReady = false;
        setCompareMode(_compare);
    }

    // ── 자동 품질 단계 — 처음 3초 FPS 중앙값이 30 미만이면 무거운 것부터 끈다(오르면 3초 더 재서 최대 4번) ──
    function _applyQualityTier(tier) {
        if (_bloomPass) _bloomPass.enabled = tier < 1;
        if (_waterRT && tier >= 2 && _waterRT.width > 256) _waterRT.setSize(256, 256);
        if (mainDirLight) mainDirLight.castShadow = tier < 3;
        if (tier >= 4) _applyWavesToWater();
    }

    // 표본은 시간 가중 — 프레임이 1/60초를 몇 번 덮었는지만큼(최대 1초분) 넣는다. 느린 기계도 3초 안에 표본이 차고,
    // 중앙값이 '시간의 절반 이상을 어떤 속도로 보냈나'가 된다. 첫 0.5초(셰이더 컴파일)·숨은 탭·5초 넘는 멈춤은 뺀다.
    function _qualitySample(frameS, elapsed) {
        if (_qChecks >= 4 || !window.QualityTiers || !(frameS > 0) || frameS > 5 || elapsed < 0.5 || document.hidden) return;
        if (!_qStart) _qStart = elapsed;
        for (var k = Math.min(60, Math.max(1, Math.round(frameS * 60))); k > 0; k--) _qSamples.push(1 / frameS);
        if (elapsed - _qStart < 3 || _qSamples.length < 30) return;
        var next = QualityTiers.decide(_qSamples, _qTier);
        _qSamples = [];
        _qStart = 0;
        if (next === _qTier) { _qChecks = 4; return; }   // 충분히 빠르다 — 이번 화면은 측정 끝
        _qTier = next;
        _qChecks++;
        _applyQualityTier(_qTier);
    }

    // ── buildShip(type) — 코드 모형을 바로 띄우고, 출처가 있는 GLB 가 있으면 받아서 바꾼다 ──
    function buildShip(type) {
        var THREE = window.THREE;
        var color = (window.SHIP_COLORS && window.SHIP_COLORS[type]) || '#6b7280';

        if (!shipEnvMap) buildShipEnvMap();

        shipGroup = new THREE.Group();
        // Yaw(선수)를 최외곽 회전으로 둬야 roll(x)·pitch(z)가 선체 로컬축에 고정된다.
        // 기본 'XYZ'는 roll이 월드 X 기준이라 선수를 돌리면 roll/pitch가 뒤섞여 보인다.
        // (yaw=0에서는 'XYZ'와 수학적으로 동일 → 정면파 케이스는 불변.)
        shipGroup.rotation.order = 'YXZ';

        var ship = window.shipDataMap && window.shipDataMap[currentMmsi];
        ShipBuilders.setEnvMap(shipEnvMap);
        var codeModel = ShipBuilders.buildShipModel(type, color, ship && ship.name, ship);
        shipGroup.add(codeModel);
        _normalizeShipLength(shipGroup);

        _modelCredit = null;
        var group = shipGroup;
        _loadCredits(function (credits) {
            var m = ShipBuilders.modelFor(type, credits);
            if (!m) return;
            loadGltfModel(m.url, SHIP_SCENE_LEN / _hullScale, function (model) {
                if (!model || shipGroup !== group) return;   // 그사이 다른 배로 바뀜
                group.remove(codeModel);
                codeModel.traverse(function (o) { if (o.geometry) o.geometry.dispose(); });
                group.add(model);
                _modelCredit = m.credit;
                if (shipGroupPred) _clonePredShip();
            });
        });

        // Rim light
        var rimLight = new THREE.DirectionalLight(0x88aacc, 0.6);
        rimLight.position.set(-15, 8, -10);
        shipGroup.add(rimLight);

        // Enable shadows on all ship meshes
        shipGroup.traverse(function (child) {
            if (child.isMesh) {
                child.castShadow = true;
                child.receiveShadow = true;
            }
        });

        buildNavLights(type);

        _draftY = ShipBuilders.waterlineY(type);
        shipGroup.position.y = -_draftY * _hullScale;
        scene.add(shipGroup);
    }

    // ── buildNavLights() — COLREG navigation lights (port/starboard/stern/masthead) ──
    var navLights = [];
    function buildNavLights(type) {
        var THREE = window.THREE;
        var tod = getActiveTod();
        // 항해등은 박명/야간에만 켠다. 골든·한낮(대낮)엔 끈다 — 한낮에 빨강·초록 등이
        // 켜져 '시간 따라 변한다'처럼 보였던 버그.
        if (tod === 'day' || tod === 'noon') return;

        // Ship dimensions by type for light placement
        var dims = {
            tanker: { bow: 10, stern: -8, beam: 2.2, mast: 8, deck: 3.0 },
            cargo: { bow: 9, stern: -7, beam: 1.9, mast: 7.5, deck: 3.0 },
            passenger: { bow: 10, stern: -8, beam: 2.3, mast: 9, deck: 5.0 },
            fishing: { bow: 5, stern: -4, beam: 1.4, mast: 5, deck: 2.5 },
            military: { bow: 9, stern: -7, beam: 1.6, mast: 7, deck: 3.5 },
            tug: { bow: 4, stern: -3, beam: 1.6, mast: 5, deck: 3.0 },
            other: { bow: 6, stern: -5, beam: 1.5, mast: 6, deck: 3.0 }
        };
        var d = dims[type] || dims['other'];

        var intensity = (tod === 'night') ? 2.0 : 1.0;
        var distance = (tod === 'night') ? 25 : 15;

        // Glow sprite texture (shared)
        var canvas = document.createElement('canvas');
        canvas.width = 32;
        canvas.height = 32;
        var ctx = canvas.getContext('2d');
        var grad = ctx.createRadialGradient(16, 16, 0, 16, 16, 16);
        grad.addColorStop(0, 'rgba(255,255,255,1)');
        grad.addColorStop(0.3, 'rgba(255,255,255,0.6)');
        grad.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, 32, 32);
        var glowTex = new THREE.CanvasTexture(canvas);

        // 현등은 선체 폭이 꽉 찬 중앙부 현측에 — 선수 쪽은 선체가 가늘어 등이 허공에 뜬다
        var sideZ = d.beam * ShipBuilders.beamScale(type) + 0.05;
        var lights = [
            // 좌현 — 빨강 (선수 +x · 위 +y 에서 우현은 +z, 좌현은 -z)
            { color: 0xff0022, x: 0, y: d.deck + 0.5, z: -sideZ, glow: 0xff2222 },
            // 우현 — 초록
            { color: 0x00ff44, x: 0, y: d.deck + 0.5, z: sideZ, glow: 0x22ff44 },
            // Stern — white
            { color: 0xfff8e0, x: d.stern + 0.5, y: d.deck + 0.5, z: 0, glow: 0xfff8e0 },
            // Masthead — white
            { color: 0xfff8e0, x: d.bow * 0.3, y: d.mast + 1.5, z: 0, glow: 0xfff8e0 }
        ];

        for (var i = 0; i < lights.length; i++) {
            var cfg = lights[i];

            // Point light
            var pl = new THREE.PointLight(cfg.color, intensity, distance);
            pl.position.set(cfg.x, cfg.y, cfg.z);
            shipGroup.add(pl);

            // Small physical bulb mesh
            var bulbGeo = new THREE.SphereGeometry(0.12, 8, 8);
            var bulbMat = new THREE.MeshBasicMaterial({ color: cfg.color });
            var bulb = new THREE.Mesh(bulbGeo, bulbMat);
            bulb.position.set(cfg.x, cfg.y, cfg.z);
            shipGroup.add(bulb);

            // Glow sprite
            var spriteMat = new THREE.SpriteMaterial({
                map: glowTex,
                color: cfg.glow,
                transparent: true,
                opacity: (tod === 'night') ? 0.7 : 0.4,
                depthWrite: false,
                blending: THREE.AdditiveBlending
            });
            var sprite = new THREE.Sprite(spriteMat);
            sprite.scale.set(1.5, 1.5, 1);
            sprite.position.set(cfg.x, cfg.y, cfg.z);
            shipGroup.add(sprite);

            navLights.push({ light: pl, bulb: bulb, sprite: sprite, mat: spriteMat });
        }
    }

    var lastFrameTime = 0;
    function startAnimation() {
        clockStart = performance.now();
        lastFrameTime = clockStart;
        cameraAnimating = true;
        cameraAnimStart = 0;
        camera.position.set(CAM_START.x, CAM_START.y, CAM_START.z);
        camera.lookAt(0, 2, 0);
        if (controls) controls.enabled = false;

        function loop() {
            animFrameId = requestAnimationFrame(loop);

            var now = performance.now();
            var frameS = (now - lastFrameTime) / 1000;
            var dt = Math.min(frameS, 0.1); // cap at 100ms
            lastFrameTime = now;
            var elapsed = (now - clockStart) / 1000;
            _qualitySample(frameS, elapsed);

            animateCamera(elapsed);
            updateCameraPresetAnim(elapsed);
            // ── Cloud animation: slow drift + gentle bobbing ──
            if (cloudGroup) {
                cloudGroup.rotation.y = elapsed * 0.008;
                for (var ci = 0; ci < _cloudSprites.length; ci++) {
                    var cs = _cloudSprites[ci];
                    // Gentle vertical bob
                    cs.sprite.position.y = cs.baseY + Math.sin(elapsed * cs.bobFreq * Math.PI * 2 + ci) * cs.bobAmp;
                    // Subtle opacity breathing
                    cs.mat.opacity = cs.baseOpacity + Math.sin(elapsed * 0.15 + ci * 1.5) * 0.05;
                }
            }

            // ── Turn scenario computation ──
            var turnState = computeTurnState(dt);

            // ── Ship heading & speed ──
            var headingRad = (baseHeading + (turnScenarioActive ? turnHeading : 0)) * Math.PI / 180;
            var targetSpeed = shipSpeed;
            if (turnScenarioActive && turnPhase === 'turning') {
                targetSpeed = shipSpeed * 0.7;
            } else if (turnScenarioActive && (turnPhase === 'entering' || turnPhase === 'exiting')) {
                targetSpeed = shipSpeed * 0.85;
            }
            // Smooth speed transitions — no sudden jumps between phases
            var speedLerp = 1 - Math.pow(0.05, dt);
            smoothSpeed += (targetSpeed - smoothSpeed) * speedLerp;

            // ── Move ship forward in world space ──
            var moveRate = smoothSpeed * 0.8; // scene units/sec
            shipWorldPos.x += Math.cos(headingRad) * moveRate * dt;
            shipWorldPos.z -= Math.sin(headingRad) * moveRate * dt;

            // ── Environment follows ship — sky, water, clouds move with ship ──
            if (skyGroup) {
                skyGroup.position.x = shipWorldPos.x;
                skyGroup.position.z = shipWorldPos.z;
            }
            if (waterMesh) {
                waterMesh.position.x = shipWorldPos.x;
                waterMesh.position.z = shipWorldPos.z;
            }
            if (cloudGroup) {
                cloudGroup.position.x = shipWorldPos.x;
                cloudGroup.position.z = shipWorldPos.z;
            }
            // ── Animate sea markers (stationary in world, ship passes them) ──

            animateWater(elapsed);

            // Weather-dynamic fog & clouds (수중일 땐 수중 fog를 유지하므로 건너뜀)
            var wxDyn = getWeatherModifiers();
            if (scene.fog && !_underwater) scene.fog.density = wxDyn.fogDensity;
            if (_cloudSprites) {
                for (var ci = 0; ci < _cloudSprites.length; ci++) {
                    var cs = _cloudSprites[ci];
                    cs.mat.opacity = Math.min(1, cs.baseOpacity * (wxDyn.cloudOpacity / 0.5));
                }
            }


            // Advance simulated wave time (separate from elapsed so timeScale only affects waves, not clouds/water)
            simWaveTime += dt * _timeScale;

            // Gerstner surface time — same value the ship heave samples below (kept in sync)
            if (_waterPatched && waterMesh && waterMesh.material.uniforms && waterMesh.material.uniforms.uTime) {
                waterMesh.material.uniforms.uTime.value = simWaveTime;
            }

            // Roll & Pitch calculation — scaled by wave height (2m baseline)
            var waveScale = Math.max(weather.waveHeight / 2.0, 0.3);
            var freqScale = weather.wavePeriod ? (8 / weather.wavePeriod) : 1;

            // Base wave-induced roll — primary swell + secondary + tertiary harmonics
            // (no Math.random — deterministic harmonics prevent per-frame jitter)
            var w1 = simWaveTime * rollParams.freq * Math.PI * 2 * freqScale;

            // Resonance amplification — when wave period approaches the ship's
            // natural roll period, each successive wave reinforces the swing
            // instead of cancelling. Real ships see 2-4x amplitude at resonance.
            // Matches the panel's _resonanceRisk thresholds for visual consistency.
            // 조우주기 기준 — 속력·침로를 바꾸면 흔들림도 실제로 달라진다(판정·상세 분석과 같은 입력)
            var resonanceMult = RollPhysics.resonanceMultiplier(naturalRollPeriod, _currentEncounterT());

            // 조우각(encounter angle) — 피치 계산에 사용(롤은 아래 실제 빔 경사로 직접 구동).
            var encRel = ((weather.waveDirection || 0) - (baseHeading + (turnScenarioActive ? turnHeading : 0))) * Math.PI / 180;

            // Wave groups(파도 세트) — 느리고 서로 무관한 두 엔벨로프(주기 ~72s·~153s)로
            // 흔들림 폭이 차오르고 잦아든다. 실제 바다의 '몇 번 크게 → 잠잠' 리듬.
            var groupEnv = 0.78 + 0.22 * Math.sin(simWaveTime * 0.087) * Math.sin(simWaveTime * 0.041 + 0.6);

            // ── 롤 구동 = 실제 빔(좌우) 방향 파경사 ──
            // 피치가 선수방향 수면을 샘플하듯, 롤도 좌우현 지점의 실제 Gerstner 높이차로
            // 구동한다 → 보이는 옆파와 위상이 동기되고, 조우각도 자동 반영(정면/뒷파면 좌우
            // 파고차≈0 → 롤 작음, 옆파면 최대). 공진 배수·파도세트 엔벨로프는 그대로 곱한다.
            var ROLL_GAIN = 2.4;   // 수면 경사(rad→deg)를 현실적 롤 진폭으로 키우는 게인 — 시각 튜닝값
            var waveRoll;
            if (window.Gerstner && _waves.length) {
                var _rbL = SHIP_SCENE_LEN / 3;                          // 빔 샘플 거리 — 길이의 1/3(기존 보정값 유지)
                var _rbx = -Math.sin(headingRad), _rby = Math.cos(headingRad);
                var _hPort = Gerstner.heightAt(_waves, _rbL * _rbx, _rbL * _rby, simWaveTime);
                var _hStbd = Gerstner.heightAt(_waves, -_rbL * _rbx, -_rbL * _rby, simWaveTime);
                var beamSlopeDeg = Math.atan2(_hPort - _hStbd, 2 * _rbL) * 180 / Math.PI;
                waveRoll = beamSlopeDeg * ROLL_GAIN * resonanceMult * groupEnv;
            } else {
                // Gerstner 부재 — 옛 파라메트릭 모델로 폴백(조우각은 beamFactor로 반영).
                var beamFactor = 0.2 + 0.8 * Math.abs(Math.sin(encRel));
                var primaryRoll = rollParams.amp * waveScale * resonanceMult * Math.sin(w1);
                var secondaryRoll = rollParams.amp * 0.35 * waveScale * Math.sin(w1 * 0.63 + 1.2);
                var tertiaryRoll = rollParams.amp * 0.18 * waveScale * Math.sin(w1 * 1.47 + 2.7);
                waveRoll = (primaryRoll + secondaryRoll + tertiaryRoll) * beamFactor * groupEnv;
            }

            // Turn-induced heel: 선회 방향으로 기울임 (좌선회→좌로 기울고 메트로놈도 좌로)
            var turnHeel = 0;
            if (turnScenarioActive && turnState.rudderAngle !== 0) {
                turnHeel = turnState.rudderAngle * 0.32;   // 0.22→0.32 — 선회 heel 강화
            }
            // 좌현/우현 고정 선회는 주기의 '직진' 구간(8s)에도 그쪽으로 최소 7° 기본 list 를 유지한다.
            // → 직진과 확실히 구분되고 횡요가 더 잘 보인다. (turnDirection: +1 우현 / -1 좌현)
            if (turnScenarioActive && (turnDirection === 1 || turnDirection === -1)) {
                if (Math.abs(turnHeel) < 7) turnHeel = turnDirection * 7;
            }

            // Combined roll — 상한 ±35°(위험 기준 25°가 실제로 나올 수 있게, 전복 연출은 별도)
            var rawRoll = RollPhysics.clampRoll(waveRoll * turnState.rollMultiplier + turnHeel);

            // Pitch: longer period, smaller amplitude, deterministic noise.
            // 조우각상 정면·뒷파(|cos|=1)에서 피치 최대, 옆파에서 최소 — 롤과 상보적.
            var pitchScale = turnScenarioActive ? Math.min(waveScale, 0.6) : waveScale;
            pitchScale *= (0.35 + 0.65 * Math.abs(Math.cos(encRel)));
            // 자연 피치(앞뒤 끄덕임) — 실제 Gerstner 표면을 뱃머리/선미에서 샘플해 그 경사에
            // 맞춘다(예제의 floating과 동일 원리). 긴 선체(±_hl)라 짧은 파엔 덜, 긴 swell엔 더
            // 끄덕여 사실적. 같은 simWaveTime 이라 보이는 물결과 동기. (롤은 물리 모델 유지)
            var rawPitch;
            var _bowCrest = 0;   // 뱃머리 지점의 파고(>0이면 마루) — 슬램 스프레이 트리거용
            if (window.Gerstner && _waves.length) {
                var _hl = SHIP_SCENE_LEN / 2;                   // 선체 앞뒤 절반 길이(샘플 거리, 정규화 길이 기준)
                var _fx = Math.cos(headingRad), _fy = Math.sin(headingRad);  // fore-aft (plane-local)
                var _hBow = Gerstner.heightAt(_waves, _hl * _fx, _hl * _fy, simWaveTime);
                var _hStern = Gerstner.heightAt(_waves, -_hl * _fx, -_hl * _fy, simWaveTime);
                _bowCrest = _hBow;
                rawPitch = Math.atan2(_hBow - _hStern, 2 * _hl) * 180 / Math.PI;
                if (rawPitch > 12) rawPitch = 12; else if (rawPitch < -12) rawPitch = -12;
            } else {
                rawPitch = (rollParams.amp * 0.35) * pitchScale * Math.sin(w1 * 0.6)
                    + rollParams.amp * 0.12 * pitchScale * Math.sin(w1 * 1.3 + 0.8);
            }

            // Smooth roll & pitch — exponential lerp removes any remaining jitter
            var motionLerp = 1 - Math.pow(0.015, dt);  // ~τ=0.24s, smooth but responsive
            smoothRoll += (rawRoll - smoothRoll) * motionLerp;
            smoothPitch += (rawPitch - smoothPitch) * motionLerp;

            // ── Capsize override — ship rolls onto its side and floats there ──
            // During the optional pre-roll delay, the normal physics (turn heel,
            // wave roll) is left untouched so the build-up is visible.
            var capsizeSinkY = 0;
            if (_capsize) {
                if (_capsize.startTime === null) _capsize.startTime = elapsed;
                var ct = elapsed - _capsize.startTime - (_capsize.delay || 0);
                if (ct >= 0) {
                    _capsize.armed = true;
                    var capRollDeg;
                    if (ct < 3.5) {
                        var u1 = ct / 3.5;
                        capRollDeg = 90 * (u1 * u1);                    // 0° → 90° (ease-in past PoNR)
                        capsizeSinkY = 0;
                    } else if (ct < 6.5) {
                        var u2 = (ct - 3.5) / 3.0;
                        capRollDeg = 90 + 15 * u2;                      // 90° → 105°
                        capsizeSinkY = 0.6 * u2;
                    } else {
                        var capBob = 3 * Math.sin((ct - 6.5) * 0.6);    // ±3° bob
                        capRollDeg = 105 + capBob;
                        capsizeSinkY = 0.6;
                    }
                    smoothRoll = _capsize.direction * capRollDeg;
                    _capsize.sinkY = capsizeSinkY;
                }
                // ct < 0 → still in the pre-capsize delay; no roll override yet.
            }

            // ── 부력 관성 + 6-DOF 미세동요 ──
            // Heave: 수면을 즉시 추종하지 않고 스프링-댐퍼로 고유주기 출렁(지연·오버슈트 → 무게감).
            // 타깃은 선체 원점(0,0)의 실제 Gerstner 높이. Gerstner 부재 시 옛 sin bob.
            var _haveG = (window.Gerstner && _waves.length);
            var targetHeave = _haveG
                ? Gerstner.heightAt(_waves, 0, 0, simWaveTime)
                : weather.waveHeight * 0.1 * Math.sin(elapsed * 0.8);
            var _capArmed = !!(_capsize && _capsize.armed);
            if (_capArmed) {                 // 전복 중엔 침몰 곡선이 주도 → 관성 끄고 타깃에 스냅
                _heavePos = targetHeave; _heaveVel = 0;
            } else {
                var _Tn = 3.4, _zeta = 0.5;  // 고유주기 3.4s, ζ=0.5(약한 오버슈트)
                var _wn = 2 * Math.PI / _Tn;
                _heaveVel += (_wn * _wn * (targetHeave - _heavePos) - 2 * _zeta * _wn * _heaveVel) * dt;
                _heavePos += _heaveVel * dt;
            }
            // 서지/스웨이 — 물 입자 수평 궤도운동을 따라 살짝 떠밀림(보이는 물결과 동기). 요 — 측면 파경사.
            var _swayX = 0, _swayZ = 0, _yawTarget = 0;
            if (_haveG && !_capArmed) {
                var _hz = _gerstnerHoriz(_waves, 0, 0, simWaveTime);
                _swayX = _hz.x * 0.45; _swayZ = _hz.y * 0.45;   // 자유 입자보다 둔하게(선체 저항)
                var _bL = 10;
                var _bx = -Math.sin(headingRad), _by = Math.cos(headingRad);   // 빔(좌우) 방향
                var _hP = Gerstner.heightAt(_waves, _bL * _bx, _bL * _by, simWaveTime);
                var _hS = Gerstner.heightAt(_waves, -_bL * _bx, -_bL * _by, simWaveTime);
                _yawTarget = Math.atan2(_hP - _hS, 2 * _bL) * 0.6;   // 라디안, 과하지 않게 0.6배
            }
            _yawSmooth += (_yawTarget - _yawSmooth) * (1 - Math.pow(0.05, dt));

            // ── Apply ship world position + rotations ──
            if (shipGroup) {
                shipGroup.position.x = shipWorldPos.x + _swayX;
                shipGroup.position.z = shipWorldPos.z + _swayZ;
                shipGroup.position.y = -_draftY * _hullScale + _heavePos + capsizeSinkY;   // 흘수도 선체 배율만큼
                shipGroup.rotation.y = headingRad + _yawSmooth;
                shipGroup.rotation.x = smoothRoll * (Math.PI / 180);
                shipGroup.rotation.z = smoothPitch * (Math.PI / 180);
                if (shipGroupPred) {
                    shipGroupPred.position.copy(shipGroup.position);
                    shipGroupPred.rotation.y = headingRad + _yawSmooth;
                    shipGroupPred.rotation.x = smoothPredRoll * (Math.PI / 180);
                    shipGroupPred.rotation.z = smoothPredPitch * (Math.PI / 180);
                }
            }

            // ── 선수 포말(정상 bow wave) + 슬램 스프레이 ──
            // bowFoam: 속도 클수록 상시 뱃머리 포말. slam: 마루(_bowCrest>0)에 속도로 처박힐 때 물보라.
            if (sprayPoints) {
                var _bowFoam = Math.min(smoothSpeed / 14, 1) * 0.85;
                // _bowCrest 는 장면 단위(축척 반영) — 파고도 같은 단위로 나눈다. 양은 파 경사(물마루 양)에 비례.
                var _slam = Math.min(1, Math.max(0, _bowCrest) / Math.max(weather.waveHeight / _sceneScale * 0.6, 0.6 / _sceneScale))
                            * Math.min(smoothSpeed / 7, 1) * (0.25 + 0.75 * _foamAmount());
                sprayPoints.position.set(shipWorldPos.x, 0, shipWorldPos.z);   // 선체에 부착
                animateSpray(dt, headingRad, _bowFoam, _slam);
            }

            // ── 접지 그림자 — 수면 위 옅은 타원. 선체가 떠오르면 옅고 넓게, 가라앉으면 짙고 좁게. ──
            if (_contactShadow) {
                _contactShadow.position.set(shipWorldPos.x, targetHeave + 0.05, shipWorldPos.z);
                _contactShadow.rotation.y = headingRad;
                var _gap = Math.max(-0.35, Math.min(0.4, _heavePos - targetHeave));
                var _csm = _contactShadow.children[0];
                _csm.material.opacity = Math.max(0.22, 0.6 - _gap * 0.5);
                var _csc = 1 + _gap * 0.4;
                _csm.scale.set(22 * _csc, 8 * _csc, 1);
            }

            // ── Compass follows ship ──

            // ── Shadow light follows ship ──
            if (mainDirLight) {
                mainDirLight.position.set(shipWorldPos.x + 30, 40, shipWorldPos.z + 20);
                mainDirLight.target.position.set(shipWorldPos.x, 0, shipWorldPos.z);
                mainDirLight.target.updateMatrixWorld();
            }

            // ── Radar heading & turn indicator ──


            // ── Camera follows ship: position + orbit behind heading ──
            // 프리셋 전환(camPresetAnim) 중엔 그 애니메이션이 카메라를 전담 → 추종 보류(충돌 방지)
            if (!cameraAnimating && !camPresetAnim && controls) {
                var lerpFactor = 1 - Math.pow(0.02, dt);
                camFollow.x += (shipWorldPos.x - camFollow.x) * lerpFactor;
                camFollow.z += (shipWorldPos.z - camFollow.z) * lerpFactor;

                var dx = camFollow.x - controls.target.x;
                var dz = camFollow.z - controls.target.z;
                controls.target.x += dx;
                controls.target.z += dz;
                camera.position.x += dx;
                camera.position.z += dz;

                // Orbit camera to track the bow heading so the ship stays at a constant
                // viewing angle — 선수를 돌리면 카메라가 같이 돌아 롤(출렁임) 변화만 또렷이 보인다.
                // 선회뿐 아니라 정지(직진) 상태의 컴퍼스 회전도 추종한다.
                if (!_camHeadingSynced) {
                    // 첫 프레임/리셋 직후 — 현재 침로로 스냅(회전 없이) → 시작 점프 방지
                    camFollowHeading = headingRad;
                    _camHeadingSynced = true;
                } else {
                    var headingLerp = 1 - Math.pow(0.05, dt);
                    var dHeading = headingRad - camFollowHeading;
                    if (dHeading > Math.PI) dHeading -= 2 * Math.PI;
                    if (dHeading < -Math.PI) dHeading += 2 * Math.PI;
                    var rotAmount = dHeading * headingLerp;
                    camFollowHeading += rotAmount;

                    var cx = camera.position.x - controls.target.x;
                    var cz = camera.position.z - controls.target.z;
                    var cosR = Math.cos(-rotAmount);
                    var sinR = Math.sin(-rotAmount);
                    camera.position.x = controls.target.x + (cx * cosR - cz * sinR);
                    camera.position.z = controls.target.z + (cx * sinR + cz * cosR);
                }
            }

            // ── 예측값 산출 (모델 seam) ──
            if (window.RollPrediction) {
                var _pred = RollPrediction.predictRoll(
                    { roll: smoothRoll, pitch: smoothPitch },
                    { seed: shipType, t: elapsed }
                );
                predRoll = _pred.roll;
                predPitch = _pred.pitch;
                smoothPredRoll += (predRoll - smoothPredRoll) * motionLerp;
                smoothPredPitch += (predPitch - smoothPredPitch) * motionLerp;
                // 예측 이력은 예측이 실제로 산출될 때만 쌓는다 (모듈 부재 시 0-시리즈 방지)
                predRollHistory.push(Math.abs(smoothPredRoll));
                if (predRollHistory.length > 60) predRollHistory.shift();
                predPitchHistory.push(Math.abs(smoothPredPitch));
                if (predPitchHistory.length > 60) predPitchHistory.shift();
            }
            var absRoll = Math.abs(smoothRoll);
            var absPitch = Math.abs(smoothPitch);
            _traceSample(dt, elapsed, smoothRoll, smoothPredRoll);   // 상세 서랍 트레이스 (부호 있는 값)
            _riskSample(dt, elapsed, smoothRoll, smoothPredRoll);    // 판정 카드 · 비교 라벨

            // Encounter period drifts with heading/speed — 2Hz is plenty for the panel
            _analysisAccum += dt;
            if (_analysisAccum >= 0.5) {
                _analysisAccum = 0;
                updateAnalysis();
            }

            // Push to history, cap at 60
            rollHistory.push(absRoll);
            if (rollHistory.length > 60) rollHistory.shift();
            pitchHistory.push(absPitch);
            if (pitchHistory.length > 60) pitchHistory.shift();

            // (선수 추종 카메라는 위 'Camera follows ship' 블록의 camFollowHeading에서 처리)

            // ── Camera roll sync — tilt camera with ship roll ──
            var camRollRad = smoothRoll * (Math.PI / 180) * 0.3;  // 30% of ship roll
            camera.up.set(Math.sin(camRollRad), Math.cos(camRollRad), 0);

            if (controls) controls.update();

            // ── 수중 모드 전환 — 카메라가 수면보다 낮아지면 잠수 뷰 ──
            _setUnderwater(camera.position.y < SURFACE_Y);

            // Update God Rays sun screen position
            if (godRaysShaderPass && sunPosition) {
                var sunWorld = sunPosition.clone().multiplyScalar(100);
                sunWorld.add(new THREE.Vector3(shipWorldPos.x, 0, shipWorldPos.z));
                var sunScreen = sunWorld.clone().project(camera);
                godRaysShaderPass.uniforms['lightPos'].value.set(
                    (sunScreen.x + 1) / 2,
                    (sunScreen.y + 1) / 2
                );
            }

            if (_compare && splitView) {
                renderSplit();
            } else if (composer) {
                composer.render();
            } else if (renderer && scene && camera) {
                renderer.render(scene, camera);
            }
        }

        loop();
    }

    // ── buildInfoPanel(ship) ──
    // Estimate natural roll period from ship beam (rough approximation, T = 0.85·B/√GM, GM ≈ 0.05·B)
    function _estimateRollPeriod(ship, shipTypeKey) {
        var freq = (ROLL_PARAMS[shipTypeKey] && ROLL_PARAMS[shipTypeKey].freq) || 0.08;
        return RollPhysics.naturalRollPeriod(ship, 1.0 / freq);   // 폭 1m·폭 > 길이 같은 AIS 값은 버린다
    }

    function _resonanceRisk(naturalPeriod, wavePeriod) {
        if (!wavePeriod || wavePeriod <= 0) return { level: 'safe', label: '판정 불가' };
        var delta = Math.abs(naturalPeriod - wavePeriod), T = RollRisk.THRESHOLDS;
        if (delta < T.resoDangerS) return { level: 'danger', label: '공진 위험' };
        if (delta < T.resoCautionS) return { level: 'caution', label: '공진 주의' };
        return { level: 'safe', label: '안전 범위' };
    }

    // Encounter period Te = Tw / (1 − 2π·U·cos(μ)/(g·Tw)) — μ is the angle between
    // wave propagation and ship heading (0 = following seas, 180 = head seas).
    // 지금 조건의 조우주기 — 물리 증폭·상세 공진 분석·판정이 모두 이 한 값을 쓴다.
    function _currentEncounterT() {
        var waveT = (weather && weather.wavePeriod) || 0;
        // 파가 나아가는 쪽(오는 쪽 + 180°)과 선수의 각 — 0° = 뒤따르는 파, 180° = 마주 오는 파
        var relAngle = ((weather && weather.waveDirection) || 0) + 180 - (baseHeading + (turnScenarioActive ? turnHeading : 0));
        return RollPhysics.encounterPeriod(waveT, shipSpeed, relAngle);
    }

    var ANALYSIS_AXIS_MAX = 24; // seconds — full width of the period axis

    function _periodPct(t) {
        return Math.max(0, Math.min(100, t / ANALYSIS_AXIS_MAX * 100));
    }

    // One-sentence explanation of WHY the current verdict was reached — shown under
    // the period axis so the badge is never unexplained.
    function _analysisReason(naturalP, te, risk) {
        if (!te || !isFinite(te)) return '파주기 정보가 없어 공진 위험을 판정할 수 없습니다.';
        var d = Math.abs(naturalP - te).toFixed(1);
        var base = '현재 속력·침로에서 배가 파도를 만나는 주기(조우주기)는 ' + te.toFixed(1) + 's. ';
        if (risk.level === 'danger') {
            return base + '선체가 스스로 흔들리는 고유주기(' + naturalP.toFixed(1) + 's)와 ' + d + 's 차이 — 매 파도가 횡요를 증폭시키는 공진 구간입니다.';
        }
        if (risk.level === 'caution') {
            return base + '선체 고유주기(' + naturalP.toFixed(1) + 's)와 ' + d + 's 차이로 공진 구간에 근접해 있습니다.';
        }
        return base + '선체 고유주기(' + naturalP.toFixed(1) + 's)와 ' + d + 's 떨어져 있어 공진 가능성이 낮습니다.';
    }

    // Refresh the live parts of the ANALYSIS section: encounter period shifts with
    // speed/heading (turn scenario) and weather overrides, so resonance is judged
    // on Te vs the natural period, not the raw wave period.
    var _analysisAccum = 0;

    var RESO_SCALE = 5.5;   // 공진 여유 막대 가로 끝(초) — 위험 1s·주의 2.5s 구간이 막대 앞쪽에 보이게

    function updateAnalysis() {
        var teEl = document.getElementById('rv-an-te');
        if (!teEl) return;

        var te = _currentEncounterT();
        var risk = _resonanceRisk(naturalRollPeriod, isFinite(te) ? te : 0);
        var margin = (isFinite(te) && te > 0) ? Math.abs(naturalRollPeriod - te) : null;

        var reso = document.getElementById('rv-reso');
        if (reso) {
            reso.dataset.level = risk.level;
            _txt('rv-reso-val', margin === null ? (te === Infinity ? '여유 큼' : '—') : margin.toFixed(1) + ' s');
            var mk = document.getElementById('rv-reso-mark');
            if (mk) mk.style.left = (margin === null ? 100 : Math.min(margin, RESO_SCALE) / RESO_SCALE * 100) + '%';
        }
        if (_drawerOpen) {
            _txt('rv-live-roll', Math.abs(smoothRoll).toFixed(1) + '°');
            _txt('rv-live-pitch', Math.abs(smoothPitch).toFixed(1) + '°');
            _txt('rv-live-tn', naturalRollPeriod.toFixed(1) + ' s');
            _txt('rv-live-te', !te ? '—' : (isFinite(te) ? te.toFixed(1) + ' s' : '∞'));
            // 파를 받는 각도에 따른 횡요 강도 — 물리의 beamFactor 와 같은 식(옆파일수록 강하다)
            var hNow = baseHeading + (turnScenarioActive ? turnHeading : 0);
            var bf = 0.2 + 0.8 * Math.abs(Math.sin(_offBow(hNow) * Math.PI / 180));
            _txt('rv-live-intensity', (bf >= 0.82 ? '강함' : bf >= 0.5 ? '보통' : '약함') + ' · ' + _encLabel(hNow));
        }

        teEl.textContent = !te ? '-' : (isFinite(te) ? te.toFixed(1) + ' s' : '∞');

        var marginEl = document.getElementById('rv-an-margin');
        if (marginEl) {
            marginEl.textContent = margin === null ? '-' : margin.toFixed(1) + ' s';
            marginEl.className = 'rv-info-value rv-an-margin rv-an-margin-' + risk.level;
        }

        var pill = document.getElementById('rv-an-resonance');
        if (pill) {
            pill.textContent = risk.label;
            pill.className = 'rv-info-value rv-resonance rv-resonance-' + risk.level;
        }

        var marker = document.getElementById('rv-period-marker-te');
        if (marker) {
            marker.style.left = _periodPct(isFinite(te) ? te : ANALYSIS_AXIS_MAX) + '%';
            marker.setAttribute('data-level', risk.level);
        }

        var note = document.getElementById('rv-an-note');
        if (note) note.textContent = _analysisReason(naturalRollPeriod, te, risk);
    }

    function buildInfoPanel(ship) {
        var panel = document.createElement('div');
        panel.className = 'roll-viewer-panel';

        var typeKey = getShipTypeKey(ship);
        var typeLabel = {
            cargo: '화물선', tanker: '탱커', passenger: '여객선',
            fishing: '어선', military: '군함', tug: '예인선', other: '기타'
        }[typeKey] || '기타';

        // Use the capped shipSpeed instead of raw SOG (AIS can have errors like 102kt)
        var sogVal = sogSignalLost
            ? shipSpeed.toFixed(1) + ' kn (신호없음, 기본값)'
            : shipSpeed.toFixed(1) + ' kn';

        // Voyage info — fall back to '-' for missing AIS fields
        var destination = (ship.destination && ship.destination !== 'UNKNOWN') ? ship.destination : '-';
        var eta = ship.eta || '-';
        var statusLabel = ship.status || '-';
        var callsign = ship.callsign || '-';
        var imo = ship.imo ? String(ship.imo) : '-';

        // Roll analysis — natural period vs the period the ship actually meets the
        // waves at (encounter period, depends on speed and heading)
        var naturalPeriod = _estimateRollPeriod(ship, typeKey);
        var wavePeriodObs = (_baseWeather && _baseWeather.wavePeriod) || 0;
        var encounterT = _currentEncounterT();
        var resonance = _resonanceRisk(naturalPeriod, isFinite(encounterT) ? encounterT : 0);
        var marginInit = (isFinite(encounterT) && encounterT > 0) ? Math.abs(naturalPeriod - encounterT) : null;
        var RT = RollRisk.THRESHOLDS;
        var hdgVal = ship.heading !== undefined ? ship.heading + '°' : (ship.cog !== undefined ? parseFloat(ship.cog).toFixed(0) + '°' : '-');

        panel.innerHTML =
            '<div class="roll-viewer-section">' +
            '<div class="roll-viewer-section-title">선박 정보</div>' +
            '<div class="rv-info-row"><span class="rv-info-label">선명</span><span class="rv-info-value">' + (ship.name || 'UNKNOWN') + '</span></div>' +
            '<div class="rv-info-row"><span class="rv-info-label">MMSI</span><span class="rv-info-value">' + (ship.mmsi || currentMmsi) + '</span></div>' +
            '<div class="rv-info-row"><span class="rv-info-label">선종</span><span class="rv-info-value">' + typeLabel + '</span></div>' +
            '<div class="rv-info-row"><span class="rv-info-label">속력</span><span class="rv-info-value">' + sogVal + '</span></div>' +
            '<div class="rv-info-row"><span class="rv-info-label">침로</span><span class="rv-info-value">' + hdgVal + '</span></div>' +
            '</div>' +
            '<div class="roll-viewer-section">' +
            '<div class="roll-viewer-section-title">항해 정보</div>' +
            '<div class="rv-info-row"><span class="rv-info-label">목적지</span><span class="rv-info-value">' + destination + '</span></div>' +
            '<div class="rv-info-row"><span class="rv-info-label">ETA</span><span class="rv-info-value">' + eta + '</span></div>' +
            '<div class="rv-info-row"><span class="rv-info-label">상태</span><span class="rv-info-value">' + statusLabel + '</span></div>' +
            '<div class="rv-info-row"><span class="rv-info-label">호출부호</span><span class="rv-info-value">' + callsign + '</span></div>' +
            '<div class="rv-info-row"><span class="rv-info-label">IMO</span><span class="rv-info-value">' + imo + '</span></div>' +
            '</div>' +
            // ROLL/PITCH sections relocated to the prediction modal on the canvas — they are
            // simulation OUTPUT, not real data. The side panel keeps only observed values.
            '<div class="roll-viewer-section">' +
            '<div class="roll-viewer-section-title">기상</div>' +
            '<div class="rv-info-row"><span class="rv-info-label">풍속</span><span class="rv-info-value" id="rv-weather-wind">' + weather.windSpeed + ' kt</span></div>' +
            '<div class="rv-info-row"><span class="rv-info-label">파고</span><span class="rv-info-value" id="rv-weather-wave">' + weather.waveHeight + ' m</span></div>' +
            '<div class="rv-info-row"><span class="rv-info-label">주기</span><span class="rv-info-value" id="rv-weather-period">' + weather.wavePeriod + ' s</span></div>' +
            '<div class="rv-info-row"><span class="rv-info-label">파향</span><span class="rv-info-value" id="rv-weather-direction">' + Math.round(weather.waveDirection) + '°</span></div>' +
            '</div>' +
            '<div class="roll-viewer-section">' +
            '<div class="roll-viewer-section-title">횡요각 분석</div>' +
            '<div class="rv-info-row"><span class="rv-info-label">고유 횡요주기</span><span class="rv-info-value">' + naturalPeriod.toFixed(1) + ' s</span></div>' +
            '<div class="rv-info-row"><span class="rv-info-label">파주기</span><span class="rv-info-value">' + (wavePeriodObs ? wavePeriodObs.toFixed(0) + ' s' : '-') + '</span></div>' +
            '<div class="rv-info-row"><span class="rv-info-label">조우주기</span><span class="rv-info-value" id="rv-an-te">' + (encounterT ? (isFinite(encounterT) ? encounterT.toFixed(1) + ' s' : '∞') : '-') + '</span></div>' +
            '<div class="rv-info-row"><span class="rv-info-label">공진 여유</span><span class="rv-info-value rv-an-margin rv-an-margin-' + resonance.level + '" id="rv-an-margin">' + (marginInit === null ? '-' : marginInit.toFixed(1) + ' s') + '</span></div>' +
            '<div class="rv-info-row"><span class="rv-info-label">공진 판정</span><span class="rv-info-value rv-resonance rv-resonance-' + resonance.level + '" id="rv-an-resonance">' + resonance.label + '</span></div>' +
            '<div class="rv-period-axis">' +
            '<div class="rv-period-track">' +
            '<div class="rv-period-zone rv-period-zone-caution" style="left:' + _periodPct(naturalPeriod - RT.resoCautionS) + '%;width:' + (_periodPct(naturalPeriod + RT.resoCautionS) - _periodPct(naturalPeriod - RT.resoCautionS)) + '%"></div>' +
            '<div class="rv-period-zone rv-period-zone-danger" style="left:' + _periodPct(naturalPeriod - RT.resoDangerS) + '%;width:' + (_periodPct(naturalPeriod + RT.resoDangerS) - _periodPct(naturalPeriod - RT.resoDangerS)) + '%"></div>' +
            '<div class="rv-period-marker rv-period-marker-tn" style="left:' + _periodPct(naturalPeriod) + '%"><span>고유</span></div>' +
            '<div class="rv-period-marker rv-period-marker-te" id="rv-period-marker-te" data-level="' + resonance.level + '" style="left:' + _periodPct(isFinite(encounterT) ? encounterT : ANALYSIS_AXIS_MAX) + '%"><span>조우</span></div>' +
            '</div>' +
            '<div class="rv-period-scale"><span>0s</span><span>6</span><span>12</span><span>18</span><span>24s</span></div>' +
            '<div class="rv-an-legend">' +
            '<span><i class="rv-an-swatch rv-an-swatch-tn"></i>고유주기</span>' +
            '<span><i class="rv-an-swatch rv-an-swatch-te"></i>조우주기</span>' +
            '<span><i class="rv-an-swatch rv-an-swatch-caution"></i>주의 ±' + RT.resoCautionS + 's</span>' +
            '<span><i class="rv-an-swatch rv-an-swatch-danger"></i>위험 ±' + RT.resoDangerS + 's</span>' +
            '</div>' +
            '<div class="rv-an-note" id="rv-an-note">' + _analysisReason(naturalPeriod, encounterT, resonance) + '</div>' +
            '</div>' +
            '</div>';

        return panel;
    }

    // ── RMSE 계산용 히스토리 버퍼 초기화 (60프레임 창) ──
    function _initHistories() {
        rollHistory = [];
        pitchHistory = [];
        predRollHistory = [];
        predPitchHistory = [];
        for (var i = 0; i < 60; i++) {
            rollHistory.push(0); pitchHistory.push(0);
            predRollHistory.push(0); predPitchHistory.push(0);
        }
    }

    // ── 횡요 트레이스 리본 — 물리 모델(실선) vs 예측(점선) 최근 90초 + 오차 밴드 ──
    // 순간 오차 숫자는 진동 신호라 반 주기마다 0↔최대를 오간다. 시간축 겹침은
    // 위상 지연(점선의 가로 밀림)·진폭 오차(봉우리 높이차)·바이어스(세로 오프셋)를
    // 형태로 구분해 보여준다. 선 인코딩은 HUD·3D와 동일(물리 모델=primary 실선, 예측=하늘 점선).
    function buildTraceRibbon() {
        var el = document.createElement('div');
        el.className = 'rv-trace';
        el.id = 'rv-trace';
        el.innerHTML =
            '<div class="rv-trace-head">' +
                '<span class="rv-trace-title">횡요 트레이스 · 최근 ' + TRACE_WINDOW + '초</span>' +
                '<span class="rv-trace-legend" aria-hidden="true">' +
                    '<span class="rv-trace-key"><i class="rv-trace-swatch"></i>물리 모델</span>' +
                    '<span class="rv-trace-key"><i class="rv-trace-swatch rv-trace-swatch-pred"></i>AI 예측 · 준비 중</span>' +
                    (RollPrediction.isMock ? '' : '<span class="rv-trace-key"><i class="rv-trace-swatch rv-trace-swatch-band"></i>오차</span>') +
                '</span>' +
            '</div>' +
            '<div class="rv-trace-body"><canvas></canvas></div>';
        traceCanvas = el.querySelector('canvas');
        traceCtx = traceCanvas.getContext('2d');
        traceBuf = [];
        traceAccum = 0;
        // 캔버스 백버퍼를 CSS 크기 × DPR로 동기화 — 접었다 펴도, 심 패널 리플로우에도 추종
        if (window.ResizeObserver) {
            traceRO = new ResizeObserver(_traceResize);
            traceRO.observe(el.querySelector('.rv-trace-body'));
        }
        // 호버 값 툴팁 + 크로스헤어 — 커서 지점의 물리 모델·예측·오차를 읽는다(애널리틱스 룩).
        var body = el.querySelector('.rv-trace-body');
        traceTip = document.createElement('div');
        traceTip.className = 'rv-trace-tip';
        traceTip.style.display = 'none';
        body.appendChild(traceTip);
        body.addEventListener('mousemove', function (e) {
            var rect = traceCanvas.getBoundingClientRect();
            traceHoverX = e.clientX - rect.left;
            if (!traceCollapsed && traceLastNow) _traceDraw(traceLastNow);
        });
        body.addEventListener('mouseleave', function () {
            traceHoverX = null;
            if (traceTip) traceTip.style.display = 'none';
            if (!traceCollapsed && traceLastNow) _traceDraw(traceLastNow);
        });
        return el;
    }

    function _traceResize() {
        if (!traceCanvas) return;
        var dpr = window.devicePixelRatio || 1;
        var w = traceCanvas.clientWidth, h = traceCanvas.clientHeight;
        if (!w || !h) return;
        traceCanvas.width = Math.round(w * dpr);
        traceCanvas.height = Math.round(h * dpr);
    }

    // 애니메이션 루프에서 호출 — TRACE_DT 간격으로 샘플을 쌓고 다시 그린다(≈10fps).
    function _traceSample(dt, now, real, pred) {
        if (!traceCtx) return;
        traceAccum += dt;
        if (traceAccum < TRACE_DT) return;
        traceAccum = 0;
        traceBuf.push({ t: now, r: real, p: window.RollPrediction ? pred : null });
        var cut = now - TRACE_WINDOW;
        while (traceBuf.length && traceBuf[0].t < cut) traceBuf.shift();
        if (!traceCollapsed) _traceDraw(now);
    }

    // '#9dbcff' → 'rgba(157, 188, 255, a)' (토큰이 hex 가 아니면 글로우 없음)
    function _hexAlpha(hex, a) {
        var m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
        return m ? 'rgba(' + parseInt(m[1], 16) + ', ' + parseInt(m[2], 16) + ', ' + parseInt(m[3], 16) + ', ' + a + ')' : 'rgba(0, 0, 0, 0)';
    }

    function _traceDraw(now) {
        var ctx = traceCtx, cv = traceCanvas;
        if (!ctx || !cv || !cv.width || traceBuf.length < 2) return;
        traceLastNow = now;
        if (!traceCol) {
            var cs = getComputedStyle(cv);   // 화면 안 토큰(.rv-sim 은 글꼴을 Pretendard 로 바꾼다)
            var _v = function (name, fb) { var v = cs.getPropertyValue(name).trim(); return v || fb; };
            traceCol = {
                real: _v('--primary', '#9dbcff'),        // 물리 모델 — 서랍에선 --secondary 하늘색(주인공 선)
                pred: _v('--accent-glow', '#94aab5'),    // 예측 — 서랍에선 회청색(.rv-drawer 가 바꾼다), 물리 모델보다 한발 물러남
                realGlow: null, predGlow: null,   // 아래에서 선 색으로
                danger: _v('--sev-danger', '#ef4444'),
                band: 'rgba(148, 170, 190, 0.14)',       // 오차 밴드 — 중립 저채도
                grid: 'rgba(148, 170, 190, 0.12)',
                zero: 'rgba(148, 170, 190, 0.32)',
                text: 'rgba(148, 170, 190, 0.7)',
                font: _v('--font-data', 'monospace')
            };
            traceCol.realGlow = _hexAlpha(traceCol.real, 0.45);
            traceCol.predGlow = _hexAlpha(traceCol.pred, 0.35);
        }
        var dpr = window.devicePixelRatio || 1;
        var w = cv.width, h = cv.height;
        var pad = 4 * dpr;
        ctx.clearRect(0, 0, w, h);

        // y-스케일: 대칭 ±(5° 배수). 커지면 즉시 확장, 줄어들 땐 0.55× 여유 — 축 덜컹임 방지.
        var maxAbs = 0;
        for (var i = 0; i < traceBuf.length; i++) {
            var b = traceBuf[i];
            var m = Math.max(Math.abs(b.r), b.p != null ? Math.abs(b.p) : 0);
            if (m > maxAbs) maxAbs = m;
        }
        var target = Math.max(5, Math.ceil(maxAbs / 5) * 5);
        if (target > traceYMax || maxAbs < traceYMax * 0.55) traceYMax = target;

        var t0 = now - TRACE_WINDOW;
        function X(t) { return (t - t0) / TRACE_WINDOW * w; }
        function Y(v) { return h / 2 - (v / traceYMax) * (h / 2 - pad); }

        // 수평 5° 그리드 + 좌측 스케일 라벨 (참조 이미지의 격자 느낌)
        ctx.lineWidth = 1;
        ctx.font = (8.5 * dpr) + 'px ' + traceCol.font;
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'left';
        for (var gv = 5; gv <= traceYMax; gv += 5) {
            ctx.strokeStyle = traceCol.grid;
            ctx.beginPath(); ctx.moveTo(0, Y(gv)); ctx.lineTo(w, Y(gv)); ctx.stroke();
            ctx.beginPath(); ctx.moveTo(0, Y(-gv)); ctx.lineTo(w, Y(-gv)); ctx.stroke();
            ctx.fillStyle = traceCol.text;
            ctx.fillText('+' + gv + '°', 4 * dpr, Y(gv));
            ctx.fillText('−' + gv + '°', 4 * dpr, Y(-gv));
        }
        // 30초 세로 그리드
        ctx.strokeStyle = traceCol.grid;
        for (var g = Math.ceil(t0 / 30) * 30; g <= now; g += 30) {
            ctx.beginPath(); ctx.moveTo(X(g), pad); ctx.lineTo(X(g), h - pad); ctx.stroke();
        }
        // 0° 기준선
        ctx.strokeStyle = traceCol.zero;
        ctx.beginPath(); ctx.moveTo(0, Y(0)); ctx.lineTo(w, Y(0)); ctx.stroke();
        // 위험 임계 ±15° — 점선 red (그리드 위)
        if (traceYMax >= 15) {
            ctx.strokeStyle = traceCol.danger;
            ctx.globalAlpha = 0.35;
            ctx.setLineDash([3 * dpr, 4 * dpr]);
            ctx.beginPath(); ctx.moveTo(0, Y(15)); ctx.lineTo(w, Y(15)); ctx.stroke();
            ctx.beginPath(); ctx.moveTo(0, Y(-15)); ctx.lineTo(w, Y(-15)); ctx.stroke();
            ctx.setLineDash([]);
            ctx.globalAlpha = 1;
        }
        // 스크린 좌표 배열 — 스무딩/밴드/호버 공용
        var realPts = [], bandPredPts = [], predPts = [];
        for (var si = 0; si < traceBuf.length; si++) {
            var s = traceBuf[si], spx = X(s.t);
            realPts.push({ x: spx, y: Y(s.r) });
            bandPredPts.push({ x: spx, y: Y(s.p != null ? s.p : s.r) });
            if (s.p != null) predPts.push({ x: spx, y: Y(s.p) });
        }

        // 오차 밴드 — 물리 모델 곡선(스무딩) → 예측 곡선(스무딩) 되돌아오는 닫힌 면. 중립 저채도.
        var hasPred = traceBuf[traceBuf.length - 1].p != null;
        if (hasPred && !RollPrediction.isMock && bandPredPts.length >= 2) {
            ctx.beginPath();
            ctx.moveTo(realPts[0].x, realPts[0].y);
            _traceCurve(ctx, realPts);
            var lastBp = bandPredPts[bandPredPts.length - 1];
            ctx.lineTo(lastBp.x, lastBp.y);
            _traceCurve(ctx, bandPredPts.slice().reverse());
            ctx.closePath();
            var bandGrad = ctx.createLinearGradient(0, pad, 0, h - pad);
            bandGrad.addColorStop(0,   'rgba(148, 170, 190, 0.03)');
            bandGrad.addColorStop(0.5, 'rgba(148, 170, 190, 0.14)');
            bandGrad.addColorStop(1,   'rgba(148, 170, 190, 0.03)');
            ctx.fillStyle = bandGrad;
            ctx.fill();
        }

        // 예측 곡선 — 밝은 파랑, 스무딩 + 글로우 (물리 모델 아래에 먼저, 살짝 얇게 = 추정)
        if (predPts.length >= 2) {
            ctx.lineWidth = 1.5 * dpr;
            ctx.strokeStyle = traceCol.pred;
            ctx.shadowColor = traceCol.predGlow;
            ctx.shadowBlur = 6 * dpr;
            ctx.beginPath();
            ctx.moveTo(predPts[0].x, predPts[0].y);
            _traceCurve(ctx, predPts);
            ctx.stroke();
            ctx.shadowBlur = 0;
        }
        // 물리 모델 곡선 — 네이비, 스무딩 + 글로우 (진실, 더 굵게)
        ctx.lineWidth = 2 * dpr;
        ctx.strokeStyle = traceCol.real;
        ctx.shadowColor = traceCol.realGlow;
        ctx.shadowBlur = 7 * dpr;
        ctx.beginPath();
        ctx.moveTo(realPts[0].x, realPts[0].y);
        _traceCurve(ctx, realPts);
        ctx.stroke();
        ctx.shadowBlur = 0;

        // 라이브 리딩 도트('지금') — 각 곡선 끝
        if (predPts.length) _traceDot(ctx, predPts[predPts.length - 1], traceCol.pred, traceCol.predGlow, 2.6 * dpr);
        _traceDot(ctx, realPts[realPts.length - 1], traceCol.real, traceCol.realGlow, 3 * dpr);

        // 호버 크로스헤어 + 마커 + 값 툴팁
        if (traceHoverX != null) _traceHover(dpr, w, h, pad, X, Y, now);
        else if (traceTip) traceTip.style.display = 'none';
    }

    // 스무딩: pts를 지나는 부드러운 베지어(Catmull-Rom). caller가 moveTo(pts[0]) 후 호출.
    function _traceCurve(ctx, pts) {
        var n = pts.length;
        if (n < 2) return;
        if (n === 2) { ctx.lineTo(pts[1].x, pts[1].y); return; }
        for (var i = 0; i < n - 1; i++) {
            var p0 = pts[i > 0 ? i - 1 : 0], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2 < n ? i + 2 : n - 1];
            var c1x = p1.x + (p2.x - p0.x) / 6, c1y = p1.y + (p2.y - p0.y) / 6;
            var c2x = p2.x - (p3.x - p1.x) / 6, c2y = p2.y - (p3.y - p1.y) / 6;
            ctx.bezierCurveTo(c1x, c1y, c2x, c2y, p2.x, p2.y);
        }
    }

    // 곡선 끝단의 발광 도트
    function _traceDot(ctx, pt, color, glow, r) {
        ctx.fillStyle = color;
        ctx.shadowColor = glow;
        ctx.shadowBlur = 8 * (window.devicePixelRatio || 1);
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.shadowBlur = 0;
    }

    // 호버 마커: 색점 + 흰 링
    function _traceMarker(ctx, x, y, color, dpr) {
        ctx.beginPath();
        ctx.arc(x, y, 4 * dpr, 0, Math.PI * 2);
        ctx.fillStyle = color; ctx.fill();
        ctx.lineWidth = 1.5 * dpr;
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
        ctx.stroke();
    }

    // 호버: 최근접 샘플 → 수직 크로스헤어 + 곡선 마커 + 값 툴팁(물리 모델/예측/오차)
    function _traceHover(dpr, w, h, pad, X, Y, now) {
        var ctx = traceCtx;
        var xDev = traceHoverX * dpr;
        var best = null, bestD = Infinity;
        for (var i = 0; i < traceBuf.length; i++) {
            var d = Math.abs(X(traceBuf[i].t) - xDev);
            if (d < bestD) { bestD = d; best = traceBuf[i]; }
        }
        if (!best) { if (traceTip) traceTip.style.display = 'none'; return; }
        var cx = X(best.t);
        ctx.save();
        ctx.strokeStyle = 'rgba(205, 220, 235, 0.5)';
        ctx.lineWidth = 1;
        ctx.setLineDash([3 * dpr, 3 * dpr]);
        ctx.beginPath(); ctx.moveTo(cx, pad); ctx.lineTo(cx, h - pad); ctx.stroke();
        ctx.restore();
        _traceMarker(ctx, cx, Y(best.r), traceCol.real, dpr);
        if (best.p != null) _traceMarker(ctx, cx, Y(best.p), traceCol.pred, dpr);
        if (traceTip) {
            var ago = Math.max(0, now - best.t);
            var html = '<div class="rv-trace-tip-t">' + ago.toFixed(1) + '초 전</div>' +
                '<div class="rv-trace-tip-row"><i style="background:' + traceCol.real + '"></i>물리 모델<b>' + best.r.toFixed(1) + '°</b></div>';
            if (best.p != null) {
                html += '<div class="rv-trace-tip-row"><i style="background:' + traceCol.pred + '"></i>AI 예측 · 준비 중<b>' + best.p.toFixed(1) + '°</b></div>';
                if (!RollPrediction.isMock) html += '<div class="rv-trace-tip-row rv-trace-tip-gap"><i></i>오차<b>' + Math.abs(best.r - best.p).toFixed(1) + '°</b></div>';
            }
            traceTip.innerHTML = html;
            traceTip.style.display = 'block';
            var cssX = cx / dpr, bodyW = traceCanvas.clientWidth, tipW = traceTip.offsetWidth || 92;
            var left = cssX + 12;
            if (left + tipW > bodyW - 4) left = cssX - 12 - tipW;
            if (left < 4) left = 4;
            traceTip.style.left = left + 'px';
            traceTip.style.top = '6px';
        }
    }

    // 좌(실제)/우(예측) 2분할 렌더. 각 패스마다 반대편 선박을 숨긴다.
    // 두 반쪽 모두 동일한 프레이밍(선박 중앙)을 보여줘야 하므로 setViewOffset은
    // 쓰지 않고 camera.aspect + setViewport/setScissor 만으로 분할한다.
    // 주의: 분할 모드는 composer(블룸/갓레이) 경로를 우회한다 — spec 4절의 의도적 트레이드오프.
    function renderSplit() {
        var THREE = window.THREE;
        if (!renderer || !scene || !camera || !THREE) return;
        var size = renderer.getSize(new THREE.Vector2());
        var w = size.x, h = size.y;
        var leftW = Math.floor(w / 2);
        var rightW = w - leftW;

        // 패널 오프셋 등 이전 프레임의 viewOffset 잔재 제거 (분할은 전체 폭 사용)
        camera.clearViewOffset();
        renderer.setScissorTest(true);

        // 좌: 실제
        if (shipGroupPred) shipGroupPred.visible = false;
        if (shipGroup) shipGroup.visible = true;
        camera.aspect = leftW / h;
        camera.updateProjectionMatrix();
        renderer.setViewport(0, 0, leftW, h);
        renderer.setScissor(0, 0, leftW, h);
        renderer.render(scene, camera);

        // 우: 예측
        if (shipGroup) shipGroup.visible = false;
        if (shipGroupPred) shipGroupPred.visible = true;
        camera.aspect = rightW / h;
        camera.updateProjectionMatrix();
        renderer.setViewport(leftW, 0, rightW, h);
        renderer.setScissor(leftW, 0, rightW, h);
        renderer.render(scene, camera);

        // 원복: 스시저 끄고, 전체 뷰포트/aspect 복원, 두 선박 모두 보이게
        renderer.setScissorTest(false);
        renderer.setViewport(0, 0, w, h);
        if (shipGroup) shipGroup.visible = true;
        if (shipGroupPred) shipGroupPred.visible = true;
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
    }

    // 한 척(기본) ↔ 모델 비교. 비교 안에서 겹쳐보기·나눠보기(setShipViewMode).
    function setCompareMode(on) {
        _compare = !!on;
        if (shipGroupPred) shipGroupPred.visible = _compare;
        [['rv-mode-single', !_compare], ['rv-mode-compare', _compare]].forEach(function (b) {
            var el = document.getElementById(b[0]);
            if (el) { el.classList.toggle('active', b[1]); el.setAttribute('aria-pressed', String(b[1])); }
        });
        var opts = document.getElementById('rv-compare-opts');
        if (opts) opts.hidden = !_compare;
        setShipViewMode(!splitView);
    }




    // ── 고스트 겹쳐보기 / 나눠보기 ──
    // 예측 선박(클론)의 머티리얼을 한 번만 자체 복제해 둔다 (실제 선박과 공유 방지).
    function _prepGhostMaterials() {
        _predGhostMats = [];
        if (!shipGroupPred) return;
        shipGroupPred.traverse(function (o) {
            if (!o.isMesh || !o.material) return;
            if (o.userData.decal) { o.visible = false; return; }   // 선명·흘수표는 고스트에 없다
            if (Array.isArray(o.material)) {
                o.material = o.material.map(function (m) { var c = m.clone(); _predGhostMats.push(c); return c; });
            } else {
                o.material = o.material.clone();
                _predGhostMats.push(o.material);
            }
        });
        _predGhostReady = true;
    }

    // 예측 선박 = 같은 모양의 반투명 하늘색 실루엣. 겹쳐보기·나눠보기 모두 같다(불투명=물리 모델, 반투명=예측).
    // 깊이를 살짝 뒤로 밀어, 실제 선박과 겹치는 곳은 가려지고 자세가 다른 만큼만 보인다(같은 깊이 줄무늬 방지).
    function _setGhost() {
        _predGhostMats.forEach(function (m) {
            m.transparent = true;
            m.opacity = 0.25;
            m.depthWrite = false;
            m.polygonOffset = true;
            m.polygonOffsetFactor = 2;
            m.polygonOffsetUnits = 4;
            if (m.color) m.color.setHex(0x8fc4ff);
            if (m.emissive) { m.emissive.setHex(0x5468e6); m.emissiveIntensity = 0.25; }
            if ('metalness' in m) m.metalness = 0.0;
            if ('roughness' in m) m.roughness = 1.0;
            if ('map' in m) m.map = null;
            if ('bumpMap' in m) m.bumpMap = null;
            m.needsUpdate = true;
        });
    }

    // overlay=true → 겹쳐보기, false → 좌우 나눠보기(스시저 분할 렌더).
    // 어느 모드든 예측 선박은 항상 고스트로 유지한다.
    function setShipViewMode(overlay) {
        splitView = !overlay;
        if (shipGroupPred && !_predGhostReady) _prepGhostMaterials();
        _setGhost();
        [['rv-view-overlay', overlay], ['rv-view-split', !overlay]].forEach(function (b) {
            var el = document.getElementById(b[0]);
            if (el) { el.classList.toggle('active', b[1]); el.setAttribute('aria-pressed', String(b[1])); }
        });
        var stage = document.getElementById('rv-stage');
        if (stage) {
            stage.classList.toggle('rv-stage--compare', _compare);
            stage.classList.toggle('rv-stage--split', _compare && splitView);
        }
        if (_resizeHandler) _resizeHandler();   // 나눠보기를 끝내면 가운데 맞춤(view offset)을 되살린다
    }

    // ── dispose() ──
    function dispose() {
        if (_onKeyDown) { document.removeEventListener('keydown', _onKeyDown); _onKeyDown = null; }
        var ds = document.getElementById('dedicatedScreen');
        if (ds) ds.classList.remove('ds-see-through');
        _qChecks = 4; _qSamples = []; _qStart = 0;   // 품질 측정 중단(단계는 유지)
        _bloomPass = null; _waterRT = null;
        _riskWin = null;
        _drawerOpen = false;
        traceCollapsed = true;

        // Stop animation loop
        if (animFrameId !== null) {
            cancelAnimationFrame(animFrameId);
            animFrameId = null;
        }

        // 트레이스 리본 정리 (traceCollapsed는 세션 내 사용자 선호로 유지)
        if (traceRO) {
            traceRO.disconnect();
            traceRO = null;
        }
        traceCanvas = null;
        traceCtx = null;
        traceBuf = [];
        traceAccum = 0;
        traceYMax = 5;
        traceHoverX = null;
        traceTip = null;
        traceLastNow = 0;

        // Remove window resize handler
        if (_resizeHandler) {
            window.removeEventListener('resize', _resizeHandler);
            _resizeHandler = null;
        }
        if (_resizeObserver) {
            _resizeObserver.disconnect();
            _resizeObserver = null;
        }


        // Dispose Three.js scene objects
        if (scene) {
            scene.traverse(function (obj) {
                if (obj.geometry) {
                    obj.geometry.dispose();
                }
                if (obj.material) {
                    if (Array.isArray(obj.material)) {
                        obj.material.forEach(function (mat) { mat.dispose(); });
                    } else {
                        obj.material.dispose();
                    }
                }
            });
        }

        // Dispose composer
        if (composer) {
            if (typeof composer.dispose === 'function') composer.dispose();
            composer = null;
        }

        // Dispose controls
        if (controls) {
            controls.dispose();
            controls = null;
        }

        // Dispose sky environment render target
        if (_skyEnvRT) { _skyEnvRT.dispose(); _skyEnvRT = null; }
        if (scene) scene.environment = null;

        // Dispose renderer
        if (renderer) {
            renderer.dispose();
            if (renderer.domElement && renderer.domElement.parentNode) {
                renderer.domElement.parentNode.removeChild(renderer.domElement);
            }
            renderer = null;
        }

        // Null out references
        scene = null;
        camera = null;
        shipGroup = null;
        if (waterNormals) { waterNormals.dispose(); }
        waterMesh = null;
        waterNormals = null;
        _underwater = false;
        _underwaterTintEl = null;
        _savedFog = null;
        wakePoints = null;
        wakeParticles = [];
        sunMesh = null;
        skyGroup = null;
        skyMesh = null;
        sunPosition = null;
        saturationPass = null;
        godRaysShaderPass = null;
        cloudGroup = null;
        _cloudSprites = [];


        navLights = [];
        sprayPoints = null;
        sprayVelocities = [];
        _contactShadow = null;
        gltfModelCache = {};
        gltfLoader = null;
        clockStart = null;
        lastFrameTime = 0;
        cameraAnimating = false;
        turnScenarioActive = false;
        turnPhase = 'straight';
        turnElapsed = 0;
        turnHeading = 0;
        shipWorldPos = { x: 0, z: 0 };
        smoothSpeed = 12;
        smoothRoll = 0;
        smoothPitch = 0;
        _capsize = null;
        camFollow = { x: 0, z: 0 };
        camFollowHeading = 0;
        _camHeadingSynced = false;
        weather = null;
        rollParams = null;
        naturalRollPeriod = null;
        currentMmsi = null;
        _baseWeather = null;
        _baseShipSpeed = null;
        _scenarioOverride = null;
        _timeScale = 1.0;
        simWaveTime = 0;
        rollHistory = [];
        pitchHistory = [];

        // 예측 선박/이력 정리
        shipGroupPred = null;
        _predGhostMats = [];
        _predGhostReady = false;
        predRollHistory = [];
        predPitchHistory = [];
        smoothPredRoll = 0;
        smoothPredPitch = 0;
        predRoll = 0;
        predPitch = 0;

        // Clear container DOM
        var container = getContainer();
        if (container) {
            container.innerHTML = '';
        }
    }

    // ── 시나리오 덮어쓰기 — 조건 패널과 AI 어시스턴트(chat.js)가 같이 쓴다 ──
    function setScenarioOverride(params) {
        if (!_baseWeather || !weather) return false;
        params = params || {};
        _scenarioOverride = Object.assign({}, _scenarioOverride || {}, params);
        // Apply weather params to the EFFECTIVE `weather` (used by simulation).
        // The side panel WEATHER section is rendered from the original baseWeather snapshot
        // at load() and is never updated, so it stays as observed values.
        var weatherKeys = ['windSpeed', 'waveHeight', 'wavePeriod', 'waveDirection'];
        weatherKeys.forEach(function (k) {
            if (params[k] !== undefined) weather[k] = params[k];
        });
        if (params.timeScale !== undefined) {
            _timeScale = Math.max(0.25, Math.min(10, params.timeScale));
        }
        if (params.shipSpeed !== undefined) {
            shipSpeed = Math.max(0, Math.min(35, params.shipSpeed));
        }
        if (window.Gerstner) { _waves = _buildWaves(); _applyWavesToWater(); }
        _conditionsChanged();
        return true;
    }

    function clearScenarioOverride() {
        if (!_baseWeather) return false;
        _scenarioOverride = null;
        _timeScale = 1.0;
        if (_baseShipSpeed !== null) shipSpeed = _baseShipSpeed;
        Object.assign(weather, _baseWeather);
        if (window.Gerstner) { _waves = _buildWaves(); _applyWavesToWater(); }
        _conditionsChanged();
        return true;
    }

    function isActive() {
        if (!currentMmsi) return false;
        var container = getContainer();
        return !!(container && container.offsetParent !== null);
    }

    // ── Capsize scenario API ──
    // direction: -1 = port (좌현/왼쪽), 1 = starboard (우현/오른쪽), 0 or undefined = random.
    // delaySec: seconds to wait before the capsize stages begin. During the delay
    //   the ship continues normal physics (turn heel, wave roll, etc.) so that
    //   "선회 → 전복" reads as a build-up rather than an instant snap. Default 0.
    // Coexists with the turn scenario — turn drives heading (rotation.y),
    // capsize drives roll (rotation.x). The turn is only frozen once the
    // capsize is *armed* (i.e. the delay has elapsed).
    function triggerCapsize(direction, delaySec) {
        if (!shipGroup) return false;
        var dir;
        if (direction === -1 || direction === 1) {
            dir = direction;
        } else {
            dir = (Math.random() < 0.5) ? -1 : 1;
        }
        var d = (typeof delaySec === 'number' && delaySec > 0) ? Math.min(delaySec, 60) : 0;
        _capsize = { startTime: null, direction: dir, sinkY: 0, delay: d, armed: false };
        _conditionsChanged();
        return true;
    }

    function clearCapsize() {
        var wasOn = !!_capsize;
        _capsize = null;
        // 횡요는 τ≈0.24초로 되돌아온다 — 2초 뒤 한 번 더 비워 복원 중 표본(70°대)이 판정에 남지 않게
        if (wasOn && clockStart) _riskResetAt = (performance.now() - clockStart) / 1000 + 2;
        _conditionsChanged();
        return true;
    }

    // ── Public API ──
    return {
        load: load,
        dispose: dispose,
        setScenarioOverride: setScenarioOverride,
        clearScenarioOverride: clearScenarioOverride,
        setTurnScenario: setTurnScenario,
        isTurnActive: function () { return turnScenarioActive; },
        triggerCapsize: triggerCapsize,
        clearCapsize: clearCapsize,
        isCapsizing: function () { return !!_capsize; },
        getCurrentMmsi: function () { return currentMmsi; },
        getLastMmsi: function () { return lastMmsi; },
        setCameraView: setCameraView,
        qualityTier: function () { return QualityTiers.TIERS[_qTier]; },   // 지금 품질 단계 — 사용자 PC 성능 진단용
        isActive: isActive
    };

})();

window.RollViewer = RollViewer;
