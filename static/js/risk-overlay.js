// ── 지구·2D 위 충돌 위험 표시 (spec §6.4) ──
// 넓게 볼 땐 고리만: 위험·경고 = 채운 고리(항상), 주의 = 얇은 빈 고리(150km 이내).
// 확대하면(150km 이내) 배당 가장 위험한 쌍 하나만 선으로 잇고, 위험 선박 이름을 띄운다.
// 어떤 쌍을 보여줄지는 RiskDisplay 가 정한다 — 배지·하단·패널과 같은 판단.
(function () {
    'use strict';

    // theme.css --sev-* 와 같은 값
    var SEV = { danger: '#ef4444', warning: '#ec7a2c', caution: '#d9a441' };
    var NEAR_M = ShipMarkerStyle.LABEL_MAX_M.risk;     // 150km
    var FAR_M = ShipMarkerStyle.LABEL_MAX_M.normal;    // 40km
    var NEAR_ZOOM_2D = 9;                               // 2D 에서 150km 고도에 해당하는 줌

    var _last = null;          // 마지막 collisionData
    var _tiers = {};           // mmsi → tier (지금 위험 쌍에 든 배)
    var _rings = null, _lines = null, _group2d = null;

    function ringUrl(tier) {
        var c = SEV[tier];
        var body = tier === 'caution'
            ? '<circle cx="15" cy="15" r="11.5" fill="none" stroke="' + c + '" stroke-width="1.2" stroke-opacity=".8"/>'
            : '<circle cx="15" cy="15" r="11.5" fill="' + c + '" fill-opacity=".16" stroke="' + c + '" stroke-width="2"/>';
        return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
            '<svg xmlns="http://www.w3.org/2000/svg" width="30" height="30" viewBox="0 0 30 30">' + body + '</svg>');
    }

    // 배마다 쌍 좌표 하나 (선박 마커는 실시간, 쌍 좌표는 10초 주기 — 고리가 약간 늦을 수 있다)
    function shipPositions(pairs) {
        var pos = {};
        pairs.forEach(function (p) {
            pos[String(p.a.mmsi)] = p.a;
            pos[String(p.b.mmsi)] = p.b;
        });
        return pos;
    }

    function labelMaxFor(mmsi) {
        return _tiers[String(mmsi)] ? NEAR_M : FAR_M;
    }

    // 선박 이름 라벨을 위험 여부에 맞춘다 — websocket.js 가 라벨을 만들 때도 부른다
    function styleLabel(lbl) {
        if (!lbl) return;
        var risky = !!_tiers[String(lbl._mmsi)];
        lbl.font = (risky ? '600' : '500') + ' 11px "Pretendard Variable", sans-serif';
        lbl.fillColor = Cesium.Color.fromCssColorString(risky ? '#ffffff' : '#dfe6f2');
        lbl.distanceDisplayCondition = new Cesium.DistanceDisplayCondition(0, risky ? NEAR_M : FAR_M);
    }

    function renderCesium(display) {
        if (typeof viewer === 'undefined' || !viewer) return;
        if (!_rings) {
            _rings = viewer.scene.primitives.add(new Cesium.BillboardCollection());
            _lines = viewer.scene.primitives.add(new Cesium.PolylineCollection());
        }
        _rings.removeAll();
        _lines.removeAll();

        var pos = shipPositions(display.pairs);
        var near = new Cesium.DistanceDisplayCondition(0, NEAR_M);
        Object.keys(_tiers).forEach(function (mmsi) {
            var tier = _tiers[mmsi], p = pos[mmsi];
            var ring = _rings.add({
                position: Cesium.Cartesian3.fromDegrees(p.lng, p.lat),
                image: ringUrl(tier),
                width: 26,
                height: 26,
                scaleByDistance: new Cesium.NearFarScalar(5e5, 1.2, 1.5e7, 0.8),
                distanceDisplayCondition: tier === 'caution' ? near : undefined,
                disableDepthTestDistance: 5e6
            });
            ring._mmsi = p.mmsi;   // 고리를 눌러도 그 배가 선택되게 (클릭·마우스 올림이 배 대신 고리에 걸려도)
        });
        RiskDisplay.oneLinePerShip(display.pairs).forEach(function (p) {
            _lines.add({
                positions: Cesium.Cartesian3.fromDegreesArrayHeights([p.a.lng, p.a.lat, 10, p.b.lng, p.b.lat, 10]),
                width: 1.5,
                distanceDisplayCondition: near,
                material: Cesium.Material.fromType('Color', {
                    color: Cesium.Color.fromCssColorString(SEV[p.tier]).withAlpha(0.8)
                })
            });
        });
        viewer.scene.requestRender();
    }

    function renderLeaflet(display) {
        if (_group2d && typeof leafletMap !== 'undefined' && leafletMap) leafletMap.removeLayer(_group2d);
        _group2d = null;
        if (currentMapMode !== '2d' || !leafletMap) return;
        if (!leafletMap._riskZoomHooked) {      // 줌 9 경계를 넘을 때 주의 고리·선·이름을 다시 판단
            leafletMap._riskZoomHooked = true;
            leafletMap.on('zoomend', refresh);
        }

        var near = leafletMap.getZoom() >= NEAR_ZOOM_2D;
        var pos = shipPositions(display.pairs);
        _group2d = L.layerGroup();
        Object.keys(_tiers).forEach(function (mmsi) {
            var tier = _tiers[mmsi], p = pos[mmsi];
            if (tier === 'caution' && !near) return;
            var ring = L.circleMarker([p.lat, p.lng], {
                radius: 9,
                color: SEV[tier],
                weight: tier === 'caution' ? 1.2 : 2,
                opacity: tier === 'caution' ? 0.8 : 1,
                fillColor: SEV[tier],
                fillOpacity: tier === 'caution' ? 0 : 0.16,
                interactive: false
            });
            if (near && p.name) {
                ring.bindTooltip(p.name, { permanent: true, direction: 'top', offset: [0, -8], className: 'risk-name-2d' });
            }
            _group2d.addLayer(ring);
        });
        if (near) {
            RiskDisplay.oneLinePerShip(display.pairs).forEach(function (p) {
                _group2d.addLayer(L.polyline([[p.a.lat, p.a.lng], [p.b.lat, p.b.lng]], {
                    color: SEV[p.tier], weight: 1.5, opacity: 0.8, interactive: false
                }));
            });
        }
        _group2d.addTo(leafletMap);
    }

    function render(collisionData) {
        _last = collisionData;
        var display = RiskDisplay.select(collisionData);
        var prevTiers = _tiers;
        _tiers = RiskDisplay.shipTiers(display.pairs);

        // 라벨: 새로 위험해진 배와 위험에서 빠진 배만 손댄다. 화면에 없는 배(뷰포트 밖·
        // 타입당 400척 제한)는 라벨이 없으니 조용히 건너뛴다.
        if (typeof shipLabelMap !== 'undefined') {
            Object.keys(prevTiers).concat(Object.keys(_tiers)).forEach(function (mmsi) {
                styleLabel(shipLabelMap[mmsi]);
            });
        }
        renderCesium(display);
        renderLeaflet(display);
    }

    function refresh() {
        if (_last) render(_last);
    }

    EventBus.on('collision:updated', render);

    window.RiskOverlay = {
        labelMaxFor: labelMaxFor,
        styleLabel: styleLabel,
        refresh: refresh
    };
})();
