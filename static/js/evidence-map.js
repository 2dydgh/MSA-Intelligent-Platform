// ── 분석 에이전트 근거를 3D 지도에 — draw_evidence 액션(backend/analyst/evidence.py) ──
// 순수 함수(toShapes·bounds)는 node:test 공용, 그리기는 브라우저(Cesium)에서만. 2D 모드면 아무것도 안 한다.
(function (root) {
  'use strict';

  function toShapes(action) {
    if (!action || !Array.isArray(action.items)) return [];
    var rid = action.rid;
    return action.items.map(function (it) {
      var base = { label: it.label || '', dashed: false, warn: !!it.warn, rid: rid };
      if (it.type === 'gap') return Object.assign(base, { kind: 'polyline', positions: [[it.from[1], it.from[0]], [it.to[1], it.to[0]]], dashed: true });
      if (it.type === 'line') return Object.assign(base, { kind: 'polyline', positions: it.points.map(function (p) { return [p[1], p[0]]; }) });
      if (it.type === 'point') return Object.assign(base, { kind: 'point', positions: [[it.at[1], it.at[0]]] });
      return null;
    }).filter(Boolean).map(function (s) {   // 키 순서를 고정(테스트·디버깅 편의)
      return { kind: s.kind, positions: s.positions, label: s.label, dashed: s.dashed, warn: s.warn, rid: s.rid };
    });
  }

  function bounds(shapes) {
    var b = null;
    (shapes || []).forEach(function (s) {
      s.positions.forEach(function (p) {
        if (!b) b = { west: p[0], south: p[1], east: p[0], north: p[1] };
        b.west = Math.min(b.west, p[0]); b.east = Math.max(b.east, p[0]);
        b.south = Math.min(b.south, p[1]); b.north = Math.max(b.north, p[1]);
      });
    });
    return b;
  }

  // ── 브라우저 전용 ──
  var _ds = null, _shapes = [];

  function _viewer() {
    var v = root.viewer;
    if (!v || !root.Cesium || (typeof root.currentMapMode !== 'undefined' && root.currentMapMode === '2d')) return null;
    return v;
  }

  function _css(name, fallback) {
    var v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fallback;
  }

  function _color(s, alpha) {
    var C = root.Cesium;
    var c = s.warn ? _css('--sev-warning', '#ec7a2c') : (s.kind === 'point' ? _css('--secondary', '#9dbcff') : _css('--primary', '#4075dd'));
    return C.Color.fromCssColorString(c).withAlpha(alpha);
  }

  function _style(e, s, alpha) {
    var C = root.Cesium;
    if (e.polyline) {
      e.polyline.material = s.dashed
        ? new C.PolylineDashMaterialProperty({ color: _color(s, alpha), dashLength: 14 })
        : new C.ColorMaterialProperty(_color(s, alpha));
    }
    if (e.point) e.point.color = _color(s, alpha);
    if (e.label) e.label.fillColor = C.Color.WHITE.withAlpha(Math.max(alpha, 0.25));
  }

  function _ensure(v) {
    if (_ds) return _ds;
    _ds = new root.Cesium.CustomDataSource('Evidence');
    v.dataSources.add(_ds);
    return _ds;
  }

  function draw(action) {
    var v = _viewer();
    if (!v) return;
    var C = root.Cesium, ds = _ensure(v);
    toShapes(action).forEach(function (s) {
      var pos = s.positions.map(function (p) { return C.Cartesian3.fromDegrees(p[0], p[1]); });
      var last = pos[pos.length - 1];
      var e = ds.entities.add({
        position: s.kind === 'point' ? pos[0] : last,
        polyline: s.kind === 'polyline' ? { positions: pos, width: 3, clampToGround: true } : undefined,
        point: s.kind === 'point' ? { pixelSize: 11, outlineColor: C.Color.BLACK.withAlpha(0.6), outlineWidth: 2,
          heightReference: C.HeightReference.CLAMP_TO_GROUND, disableDepthTestDistance: Number.POSITIVE_INFINITY } : undefined,
        label: s.label ? { text: s.label, font: '13px "Mona Sans", "Pretendard Variable", sans-serif', style: C.LabelStyle.FILL_AND_OUTLINE,
          outlineColor: C.Color.BLACK.withAlpha(0.8), outlineWidth: 3, pixelOffset: new C.Cartesian2(0, -16),
          heightReference: C.HeightReference.CLAMP_TO_GROUND, disableDepthTestDistance: Number.POSITIVE_INFINITY,
          distanceDisplayCondition: new C.DistanceDisplayCondition(0, 600000) } : undefined
      });
      e._evShape = s;
      _style(e, s, 0.95);
      _shapes.push(s);
    });
    v.scene.requestRender && v.scene.requestRender();
  }

  // keep=true: 그림만 지우고 흐림·띠는 둔다(수색 재현이 걸음마다 다시 그릴 때)
  function clear(keep) {
    _shapes = [];
    if (_ds) _ds.entities.removeAll();
    if (keep !== true) { dimLive(false); band(null); }
  }

  // 지금 떠 있는 배(·위성·항공기) 흐리게 — 근거(지난 기록·시뮬레이션)와 섞여 보이지 않게.
  // 맨 위 primitive 모음만 건드린다: 아이콘은 투명도 0.25, 이름·선·점은 숨김. 근거 층은 entity 라 영향 없음.
  // ponytail: 흐린 동안 새로 들어온 배는 2초마다 다시 흐린다(수신 갱신 경로를 건드리지 않으려고)
  var _dim = null;
  function dimLive(on) {
    var v = _viewer(), C = root.Cesium;
    if (!v || !C) return;
    if (!on) {
      if (!_dim) return;
      clearInterval(_dim.timer);
      _dim.saved.forEach(function (x) { x[0].show = x[1]; });
      _dim.bbs.forEach(function (b) { try { b.color = C.Color.WHITE; } catch (e) { /* 그새 지워진 배 */ } });
      _dim = null;
      return;
    }
    if (_dim) return;
    _dim = { saved: [], bbs: [], timer: null };
    var prims = v.scene.primitives, faint = new C.Color(1, 1, 1, 0.25);
    function apply() {
      for (var i = 0; i < prims.length; i++) {
        var p = prims.get(i);
        if (p instanceof C.BillboardCollection) {
          for (var j = 0; j < p.length; j++) { var b = p.get(j); if (b.color.alpha !== 0.25) { b.color = faint; _dim.bbs.push(b); } }
        } else if ((p instanceof C.LabelCollection || p instanceof C.PolylineCollection || p instanceof C.PointPrimitiveCollection) && p.show) {
          _dim.saved.push([p, p.show]); p.show = false;
        }
      }
    }
    apply();
    _dim.timer = setInterval(apply, 2000);
  }

  var _bandEl = null;
  function band(text) {
    if (typeof document === 'undefined') return;
    if (!_bandEl) {
      var host = document.getElementById('mapArea');
      if (!host || !text) return;
      _bandEl = document.createElement('div'); _bandEl.className = 'evidence-band'; _bandEl.setAttribute('role', 'status');
      host.appendChild(_bandEl);
    }
    _bandEl.textContent = text || '';
    _bandEl.hidden = !text;
  }

  // 열린 챗 패널이 가리는 왼쪽만큼 범위를 서쪽으로 늘려, 근거가 패널 오른쪽에 보이게
  function _flyTo(b) {
    var v = _viewer();
    if (!v || !b) return;
    var C = root.Cesium;
    var w = Math.max(b.east - b.west, 0.1), h = Math.max(b.north - b.south, 0.1);   // 점 하나도 ~10 km 범위로
    var west = b.west - w * 0.2, east = b.east + w * 0.2, south = b.south - h * 0.2, north = b.north + h * 0.2;
    // 왼쪽 챗 패널·오른쪽 정보 패널이 가리는 몫(p·q)만큼 범위를 양옆으로 늘려, 근거가 가운데 빈 곳에 보이게
    var canvasW = v.canvas.clientWidth || window.innerWidth;
    var chat = document.getElementById('chat-panel'), rp = document.getElementById('rightPanel');
    var p = chat && chat.classList.contains('chat-panel-open') ? chat.getBoundingClientRect().right / canvasW : 0;
    var q = rp && rp.classList.contains('open') ? (canvasW - rp.getBoundingClientRect().left) / canvasW : 0;
    p = Math.min(Math.max(p, 0), 0.6); q = Math.min(Math.max(q, 0), 0.4);
    var full = (east - west) / Math.max(1 - p - q, 0.2);
    west -= full * p; east += full * q;
    v.camera.flyTo({ destination: C.Rectangle.fromDegrees(west, south, east, north), duration: 1.2 });
  }

  function fit() {
    _flyTo(bounds(_shapes));
  }

  function focus(rid) {
    if (!_ds || !_viewer()) return false;
    var mine = _shapes.filter(function (s) { return s.rid === rid; });
    if (!mine.length) return false;
    _ds.entities.values.forEach(function (e) {
      if (e._evShape) _style(e, e._evShape, e._evShape.rid === rid ? 1 : 0.2);
    });
    _flyTo(bounds(mine));
    return true;
  }

  var api = { toShapes: toShapes, bounds: bounds, draw: draw, clear: clear, focus: focus, fit: fit, dimLive: dimLive, band: band };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.EvidenceMap = api;
  }
})(typeof window !== 'undefined' ? window : this);
