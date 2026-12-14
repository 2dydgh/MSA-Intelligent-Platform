// ── 첫 실행 장면 (spec §4) ──
// 로더 대신 실제 글로브로: 우주에서 저녁 경계가 보이는 지구, 해가 9시간 치를 ~1.8초에 흘러
// 제자리를 찾고, 첫 선박 데이터가 오면 1.6초 만에 기본 해역으로 들어간다. 그 뒤 크롬이 순서대로.
// 페이지를 처음 열 때만 — 재연결·이력 로딩은 상단 알약(TopBar)이 맡는다.
(function (root) {
  'use strict';

  // 카메라는 그 시각의 저녁 경계(직하점 + 90°)보다 30° 서쪽 — 경계가 화면 오른쪽에 온다.
  // 태양 직하점 경도 ≈ (12 − UTC시) × 15
  function duskCameraLon(date) {
    var h = date.getUTCHours() + date.getUTCMinutes() / 60;
    var lon = (12 - h) * 15 + 60;
    return ((lon + 180) % 360 + 360) % 360 - 180;
  }

  function pad(n) { return String(n).padStart(2, '0'); }

  function statusText(phase, opts) {
    if (phase === 'connecting') return 'AIS 연결 중';
    var o = opts || {};
    if (o.feedStatus === 'fallback') {
      var k = new Date((o.snapshotMs || 0) + 9 * 3600 * 1000);   // KST
      return '실시간 끊김 · ' + pad(k.getUTCMonth() + 1) + '-' + pad(k.getUTCDate()) + ' '
        + pad(k.getUTCHours()) + ':' + pad(k.getUTCMinutes()) + ' 스냅샷';
    }
    if (o.feedStatus === 'down') return '실시간 끊김 · 재연결 대기';
    return '선박 ' + Number(o.count || 0).toLocaleString('ko-KR') + '척 수신';
  }

  // 빠르게 출발해 길게 감속 — 카메라 이동 공통 곡선
  function expoOut(t) { return t === 1 ? 1 : 1 - Math.pow(2, -10 * t); }

  var api = { duskCameraLon: duskCameraLon, statusText: statusText, expoOut: expoOut };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;            // node:test
    return;
  }

  // ── 브라우저 ──
  var HOME = { lon: 127.5, lat: 34.0, h: 2600000 };    // map-cesium.js 의 기본 시점과 같다
  var SPACE_H = 26000000, SPACE_LAT = 20;
  var SWEEP_HOURS = 9, SWEEP_MS = 1800, MIN_SHOW_MS = 700, FLY_S = 1.6;
  var REVEAL_MS = 320 + 40 * 3 + 80;                    // --dur-enter + 스태거 3단 + 여유

  var reduced = root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var _active = false, _finishing = false, _failed = false, _startedAt = 0;
  var _sweep = null, _spin = false;

  function el() { return document.getElementById('loading'); }

  function onPreRender() {
    if (!_sweep) return;
    var t = Math.min(1, (performance.now() - _sweep.start) / SWEEP_MS);
    var e = 1 - Math.pow(1 - t, 3);
    viewer.clock.currentTime = Cesium.JulianDate.addSeconds(_sweep.from, e * SWEEP_HOURS * 3600, new Cesium.JulianDate());
    if (t >= 1) _sweep = null;
  }

  function onPostRender() {
    if (_spin) viewer.camera.rotate(Cesium.Cartesian3.UNIT_Z, -0.0009);
  }

  api.active = function () { return _active; };

  api.setStatus = function (text, isError) {
    var box = el();
    if (!box) return;
    box.classList.toggle('is-error', !!isError);
    if (isError) _failed = true;   // 실패면 착지 후 '데이터 대기 중'(정보)으로 덮지 않는다
    var t = document.getElementById('loading-text');
    if (t) t.textContent = text;
  };

  api.start = function () {
    if (_active || typeof viewer === 'undefined' || !viewer) return;
    _active = true;
    _startedAt = performance.now();
    document.body.classList.add('intro');
    var box = el();
    if (box) { box.classList.remove('gone'); box.style.display = ''; }
    api.setStatus(statusText('connecting'));
    // 안전망: 서버가 안 열리거나 첫 데이터가 8초 안에 안 와도 착지하고 상단에 '데이터 대기 중'
    setTimeout(function () { api.finish({ waiting: true }); }, 8000);
    if (reduced) return;

    viewer.camera.cancelFlight();
    viewer.camera.setView({ destination: Cesium.Cartesian3.fromDegrees(duskCameraLon(new Date()), SPACE_LAT, SPACE_H) });
    // 시계를 흘리는 동안만 연속 렌더 — 평소엔 requestRenderMode(변화 없으면 멈춤)
    viewer.scene.requestRenderMode = false;
    _sweep = { start: performance.now(), from: Cesium.JulianDate.addHours(Cesium.JulianDate.now(), -SWEEP_HOURS, new Cesium.JulianDate()) };
    _spin = true;
    viewer.scene.preRender.addEventListener(onPreRender);
    viewer.scene.postRender.addEventListener(onPostRender);
  };

  function reveal(waiting) {
    var box = el();
    if (box) box.style.display = 'none';
    document.body.classList.add('intro-reveal');
    document.body.classList.remove('intro');
    setTimeout(function () { document.body.classList.remove('intro-reveal'); }, REVEAL_MS);
    if (waiting && !_failed && root.TopBar) TopBar.status('waiting', '데이터 대기 중', 'info');
    _active = false;
    _finishing = false;
  }

  api.finish = function (opts) {
    if (!_active || _finishing) return;
    _finishing = true;
    var waiting = !!(opts && opts.waiting);
    var wait = Math.max(0, MIN_SHOW_MS - (performance.now() - _startedAt));
    setTimeout(function () {
      var home = Cesium.Cartesian3.fromDegrees(HOME.lon, HOME.lat, HOME.h);
      var box = el();
      if (box) box.classList.add('gone');
      if (reduced) {
        viewer.camera.setView({ destination: home });
        reveal(waiting);
        return;
      }
      _spin = false;
      viewer.camera.flyTo({
        destination: home,
        duration: FLY_S,
        maximumHeight: SPACE_H,
        easingFunction: expoOut,
        complete: function () {
          _sweep = null;
          viewer.scene.preRender.removeEventListener(onPreRender);
          viewer.scene.postRender.removeEventListener(onPostRender);
          viewer.clock.currentTime = Cesium.JulianDate.now();
          viewer.scene.requestRenderMode = true;
          viewer.scene.requestRender();
          reveal(waiting);
        }
      });
    }, wait);
  };

  root.Intro = api;
})(typeof window !== 'undefined' ? window : globalThis);
