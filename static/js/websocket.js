// ── Maritime OSINT Sentry — WebSocket & Ship Updates ──

// Ship size based on actual vessel length (AIS dimension data)
function getShipSize(lengthM, beamM) {
    var len = lengthM || 70;
    var bm = beamM || 12;
    var h = Math.max(11, Math.min(34, 11 + (len / 400) * 23));
    // AIS dimension reports are often garbage (beam ≥ length, tiny length).
    // Real-world beam/length stays under ~0.32 — clamp so icons stay sleek
    // (long & narrow, like a real vessel) and never become horizontal bars.
    var ratio = Math.max(0.08, Math.min(0.32, bm / len));
    var w = h * ratio * 2.2;
    return { width: Math.max(7, Math.round(w)), height: Math.round(h) };
}
window.getShipSize = getShipSize;

// ── 선박 마커 — 모양은 상태(항해 화살표 / 정지 원), 색은 종류 (ShipMarkerStyle) ──
var _shipMarkerScale = new Cesium.NearFarScalar(ShipMarkerStyle.SCALE[0], ShipMarkerStyle.SCALE[1],
                                                ShipMarkerStyle.SCALE[2], ShipMarkerStyle.SCALE[3]);

function _shipMarkerProps(ship, type) {
    var moving = ShipMarkerStyle.isMoving(ship);
    var size = moving ? ShipMarkerStyle.ICON.arrow : ShipMarkerStyle.ICON.dot;
    return {
        moving: moving,
        image: ShipMarkerStyle.iconDataUrl(SHIP_COLORS[type] || SHIP_COLORS.other, moving),
        width: size.w,
        height: size.h,
        rotation: moving ? Cesium.Math.toRadians(-ShipMarkerStyle.headingDeg(ship)) : 0
    };
}

// 마우스를 올린 선박은 거리와 상관없이 이름을 보인다. scene.pick 은 비싸서 80ms 에 한 번.
var _hoverLabelMmsi = null, _hoverPickAt = 0;
function hoverShipLabel(screenPos) {
    var now = performance.now();
    if (now - _hoverPickAt < 80) return;
    _hoverPickAt = now;
    var picked = viewer.scene.pick(screenPos);
    var mmsi = picked && picked.primitive && picked.primitive._mmsi != null ? String(picked.primitive._mmsi) : null;
    if (mmsi === _hoverLabelMmsi) return;
    var prev = _hoverLabelMmsi && shipLabelMap[_hoverLabelMmsi];
    if (prev) {
        prev.distanceDisplayCondition = new Cesium.DistanceDisplayCondition(0,
            window.RiskOverlay ? RiskOverlay.labelMaxFor(_hoverLabelMmsi) : ShipMarkerStyle.LABEL_MAX_M.normal);
    }
    _hoverLabelMmsi = mmsi;
    var cur = mmsi && shipLabelMap[mmsi];
    if (cur) cur.distanceDisplayCondition = undefined;
    viewer.scene.requestRender();
}
window.hoverShipLabel = hoverShipLabel;

// Aircraft icon SVG by type
var _aircraftIconCache = {};
function getAircraftIcon(colorHex, aircraftType) {
    var key = colorHex + '|' + (aircraftType || 'other');
    if (_aircraftIconCache[key]) return _aircraftIconCache[key];

    var c = colorHex;
    var s = '#000';
    var glow = '<defs>\
        <filter id=\'ag\' x=\'-50%\' y=\'-50%\' width=\'200%\' height=\'200%\'>\
            <feDropShadow dx=\'0\' dy=\'0\' stdDeviation=\'2\' flood-color=\'rgba(0,0,0,0.7)\'/>\
        </filter>\
    </defs>';

    var body;
    switch (aircraftType) {
        case 'civilian':
            body = '<path d=\'M16,2 L18,8 L30,18 L30,20 L18,16 L18,28 L22,32 L22,34 L16,32 L10,34 L10,32 L14,28 L14,16 L2,20 L2,18 L14,8 Z\' fill=\'' + c + '\' stroke=\'' + s + '\' stroke-width=\'1.2\' filter=\'url(#ag)\'/>';
            break;
        case 'military':
            body = '<path d=\'M16,1 L18,6 L28,16 L28,18 L18,14 L19,22 L18,28 L22,32 L22,34 L16,30 L10,34 L10,32 L14,28 L13,22 L14,14 L4,18 L4,16 L14,6 Z\' fill=\'' + c + '\' stroke=\'' + s + '\' stroke-width=\'1.2\' filter=\'url(#ag)\'/>\
                <line x1=\'16\' y1=\'1\' x2=\'16\' y2=\'34\' stroke=\'white\' stroke-width=\'0.8\' opacity=\'0.5\'/>';
            break;
        case 'helicopter':
            body = '<ellipse cx=\'16\' cy=\'18\' rx=\'5\' ry=\'8\' fill=\'' + c + '\' stroke=\'' + s + '\' stroke-width=\'1.2\' filter=\'url(#ag)\'/>\
                <line x1=\'4\' y1=\'12\' x2=\'28\' y2=\'12\' stroke=\'' + c + '\' stroke-width=\'2\' stroke-linecap=\'round\'/>\
                <line x1=\'16\' y1=\'26\' x2=\'16\' y2=\'32\' stroke=\'' + c + '\' stroke-width=\'1.5\'/>\
                <line x1=\'12\' y1=\'32\' x2=\'20\' y2=\'32\' stroke=\'' + c + '\' stroke-width=\'1.5\' stroke-linecap=\'round\'/>';
            break;
        default:
            body = '<path d=\'M16,4 L18,10 L26,18 L26,19 L18,16 L18,26 L21,30 L21,31 L16,29 L11,31 L11,30 L14,26 L14,16 L6,19 L6,18 L14,10 Z\' fill=\'' + c + '\' stroke=\'' + s + '\' stroke-width=\'1.2\' filter=\'url(#ag)\'/>';
    }

    var svg = '<svg xmlns=\'http://www.w3.org/2000/svg\' width=\'32\' height=\'36\' viewBox=\'0 0 32 36\'>' + glow + body + '</svg>';
    var url = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
    _aircraftIconCache[key] = url;
    return url;
}
window.getAircraftIcon = getAircraftIcon;

// Ship type filter checkbox handlers
SHIP_TYPES.forEach(function(type) {
    var checkbox = document.getElementById('filter-' + type);
    if (checkbox) {
        checkbox.addEventListener('change', function() {
            // Primitive Collections (라이브 3D)
            if (shipBillboards[type]) shipBillboards[type].show = checkbox.checked;
            if (shipLabels[type]) shipLabels[type].show = checkbox.checked;
            // DataSource (히스토리 모드)
            if (shipDataSources[type]) {
                shipDataSources[type].show = checkbox.checked;
            }
            // Leaflet 2D
            if (currentMapMode === '2d' && leafletMap && leafletShipLayerGroups[type]) {
                if (checkbox.checked) {
                    leafletShipLayerGroups[type].addTo(leafletMap);
                } else {
                    leafletMap.removeLayer(leafletShipLayerGroups[type]);
                }
            }
        });
    }
});

// Aircraft type filter checkbox handlers
var leafletAircraftLayerGroups = {};
var leafletAircraftMarkers = {};

// The OpenSky poller is not started at server boot — kick it off the first time
// the user enables any aircraft layer, then leave it running for the session.
var _aircraftTrackerRequested = false;
function ensureAircraftTracker() {
    if (_aircraftTrackerRequested) return;
    _aircraftTrackerRequested = true;
    fetch('/api/v1/aircraft/start', { method: 'POST' })
        .catch(function(err) {
            _aircraftTrackerRequested = false;  // allow a retry on the next toggle
            console.error('Failed to start aircraft tracker:', err);
        });
}

AIRCRAFT_TYPES.forEach(function(type) {
    var checkbox = document.getElementById('filter-ac-' + type);
    if (checkbox) {
        checkbox.addEventListener('change', function() {
            if (checkbox.checked) ensureAircraftTracker();
            if (aircraftBillboards[type]) aircraftBillboards[type].show = checkbox.checked;
            if (aircraftLabels[type]) aircraftLabels[type].show = checkbox.checked;
            if (currentMapMode === '2d' && leafletMap && leafletAircraftLayerGroups[type]) {
                if (checkbox.checked) {
                    leafletAircraftLayerGroups[type].addTo(leafletMap);
                } else {
                    leafletMap.removeLayer(leafletAircraftLayerGroups[type]);
                }
            }
        });
    }
});

// Weather Imagery Layers
var cloudLayer = null;
var weatherProvider = null;

function refreshRainviewer() {
    fetch('https://api.rainviewer.com/public/weather-maps.json')
        .then(function(res) { return res.json(); })
        .then(function(data) {
            var pastFrames = data.radar.past;
            if (!pastFrames || pastFrames.length === 0) return;
            var latestPath = pastFrames[pastFrames.length - 1].path;
            var host = data.host || 'https://tilecache.rainviewer.com';
            var tileUrl = host + latestPath + '/256/{z}/{x}/{y}/2/1_1.png';
            var newProvider = new Cesium.UrlTemplateImageryProvider({
                url: tileUrl,
                maximumLevel: 6
            });
            // 강수 레이더 가시성은 기상 칩 / wx-precipitation 토글이 관리 (기본 OFF)
            var wasVisible = cloudLayer ? cloudLayer.show : false;
            if (cloudLayer) viewer.imageryLayers.remove(cloudLayer, true);
            cloudLayer = viewer.imageryLayers.addImageryProvider(newProvider);
            cloudLayer.alpha = 0.6;
            cloudLayer.show = wasVisible;
            weatherProvider = newProvider;
            // 2D(Leaflet)용 강수 타일 URL 노출 + 표시 중이면 갱신
            window._rainviewerTileUrl = tileUrl;
            if (typeof renderPrecipitation === 'function') renderPrecipitation();
        })
        .catch(function(err) { console.warn("Rainviewer refresh failed:", err); });
}
refreshRainviewer();
setInterval(refreshRainviewer, 10 * 60 * 1000);

// 강수 레이더(cloudLayer) 토글은 weather-overlay.js의 #wx-precipitation 핸들러와
// ui-controls.js의 기상 칩 핸들러에서 관리한다. (옛 #layer-clouds 체크박스는 제거됨)

function updateShipsLayer(ships) {
    var byType = {};
    SHIP_TYPES.forEach(function(t) { byType[t] = []; });

    ships.forEach(function(ship) {
        var type = ship.type || 'other';
        if (byType[type]) byType[type].push(ship);
        else byType['other'].push(ship);
    });

    var west = -180, east = 180, south = -90, north = 90;

    if (timeMode === 'live') {
        if (currentMapMode === '2d' && leafletMap) {
            var bounds = leafletMap.getBounds();
            var buffer = 0.5;
            west = bounds.getWest() - buffer;
            east = bounds.getEast() + buffer;
            south = bounds.getSouth() - buffer;
            north = bounds.getNorth() + buffer;
        } else {
            var cameraRect = viewer.camera.computeViewRectangle();
            if (cameraRect) {
                var buffer = 0.5;
                west = Cesium.Math.toDegrees(cameraRect.west) - buffer;
                east = Cesium.Math.toDegrees(cameraRect.east) + buffer;
                south = Cesium.Math.toDegrees(cameraRect.south) - buffer;
                north = Cesium.Math.toDegrees(cameraRect.north) + buffer;
            }
        }
    }

    var MAX_SHIPS_PER_TYPE = (timeMode === 'history') ? 2000 : 400;
    var totalRendered = 0;

    // ── 히스토리 모드: 기존 Entity 방식 유지 ──
    if (timeMode === 'history') {
        SHIP_TYPES.forEach(function(type) {
            var ds = shipDataSources[type];
            if (!ds) return;

            var typeShips = byType[type];
            var existingIds = new Set();
            var typeRenderedCount = 0;

            typeShips.forEach(function(ship) {
                if (typeRenderedCount >= MAX_SHIPS_PER_TYPE) return;
                if (ship.lng < west || ship.lng > east || ship.lat < south || ship.lat > north) return;

                typeRenderedCount++;
                totalRendered++;
                existingIds.add(ship.mmsi);
                var entity = ds.entities.getById(ship.mmsi);
                var position = Cesium.Cartesian3.fromDegrees(ship.lng, ship.lat);
                var mk = _shipMarkerProps(ship, type);

                if (!entity) {
                    var hNormal = Cesium.Ellipsoid.WGS84.geodeticSurfaceNormal(position);
                    ds.entities.add({
                        id: ship.mmsi,
                        name: ship.name,
                        position: position,
                        billboard: {
                            image: mk.image,
                            width: mk.width,
                            height: mk.height,
                            rotation: mk.rotation,
                            alignedAxis: hNormal,
                            scaleByDistance: _shipMarkerScale,
                            disableDepthTestDistance: 5e6
                        }
                    });
                } else {
                    entity.position = position;
                    entity.billboard.image = mk.image;
                    entity.billboard.width = mk.width;
                    entity.billboard.height = mk.height;
                    entity.billboard.rotation = mk.rotation;
                }
            });

            ds.entities.values.forEach(function(entity) {
                if (!existingIds.has(entity.id)) {
                    ds.entities.remove(entity);
                }
            });
        });
        return;
    }

    // ── 라이브 모드: Primitive Collection 방식 ──
    SHIP_TYPES.forEach(function(type) {
        var billboards = shipBillboards[type];
        var labels = shipLabels[type];
        if (!billboards || !labels) return;

        var typeShips = byType[type];
        var seenMmsis = new Set();
        var typeRenderedCount = 0;

        typeShips.forEach(function(ship) {
            if (typeRenderedCount >= MAX_SHIPS_PER_TYPE) return;
            if (ship.lng < west || ship.lng > east || ship.lat < south || ship.lat > north) return;

            typeRenderedCount++;
            totalRendered++;
            seenMmsis.add(String(ship.mmsi));

            var position = Cesium.Cartesian3.fromDegrees(ship.lng, ship.lat);
            var mk = _shipMarkerProps(ship, type);
            var surfaceNormal = Cesium.Ellipsoid.WGS84.geodeticSurfaceNormal(position);

            var mmsiKey = String(ship.mmsi);
            var existingBb = shipBillboardMap[mmsiKey];
            if (existingBb) {
                // 항해↔정지가 바뀌면 그림·크기를 갈아 끼운다
                if (existingBb._moving !== mk.moving) {
                    existingBb._moving = mk.moving;
                    existingBb.image = mk.image;
                    existingBb.width = mk.width;
                    existingBb.height = mk.height;
                }
                // Skip update if position hasn't changed
                var prev = existingBb._prevPos;
                if (prev && prev[0] === ship.lng && prev[1] === ship.lat && prev[2] === mk.rotation) {
                    // No change — skip expensive Cartesian3/surfaceNormal recalc
                } else {
                    existingBb._prevPos = [ship.lng, ship.lat, mk.rotation];
                    existingBb.position = position;
                    existingBb.rotation = mk.rotation;
                    existingBb.alignedAxis = surfaceNormal;
                }
                var existingLabel = shipLabelMap[mmsiKey];
                if (existingLabel) {
                    if (!prev || prev[0] !== ship.lng || prev[1] !== ship.lat) {
                        existingLabel.position = position;
                    }
                    if (ship.name && existingLabel.text !== ship.name) {
                        existingLabel.text = ship.name;
                    }
                }
            } else {
                // 새 billboard 추가 (2D 마커와 같은 규칙)
                var bb = billboards.add({
                    position: position,
                    image: mk.image,
                    width: mk.width,
                    height: mk.height,
                    rotation: mk.rotation,
                    alignedAxis: surfaceNormal,
                    scaleByDistance: _shipMarkerScale,
                    disableDepthTestDistance: 5e6
                });
                bb._moving = mk.moving;
                bb._mmsi = ship.mmsi;
                bb._shipType = type;
                shipBillboardMap[String(ship.mmsi)] = bb;

                // 새 라벨 추가
                var lbl = labels.add({
                    position: position,
                    text: ship.name || '',
                    // 넓게 볼 땐 이름 없음 — 40km 이내로 확대했을 때만 (위험 선박은 RiskOverlay 가 150km 로)
                    font: '500 11px "Pretendard Variable", sans-serif',
                    fillColor: Cesium.Color.fromCssColorString('#dfe6f2'),
                    showBackground: true,
                    backgroundColor: Cesium.Color.fromCssColorString('rgba(16,22,34,0.72)'),
                    backgroundPadding: new Cesium.Cartesian2(6, 3),
                    pixelOffset: new Cesium.Cartesian2(0, -17),
                    distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, ShipMarkerStyle.LABEL_MAX_M.normal),
                    disableDepthTestDistance: 5e6
                });
                lbl._mmsi = ship.mmsi;
                if (window.RiskOverlay) RiskOverlay.styleLabel(lbl);   // 위험 선박이면 150km·굵게
                shipLabelMap[String(ship.mmsi)] = lbl;
            }
        });

        // 뷰포트 밖이거나 사라진 선박 제거
        var toRemoveMmsis = [];
        for (var mmsi in shipBillboardMap) {
            var bb = shipBillboardMap[mmsi];
            if (bb._shipType === type && !seenMmsis.has(mmsi)) {
                toRemoveMmsis.push(mmsi);
            }
        }
        toRemoveMmsis.forEach(function(mmsi) {
            billboards.remove(shipBillboardMap[mmsi]);
            labels.remove(shipLabelMap[mmsi]);
            delete shipBillboardMap[mmsi];
            delete shipLabelMap[mmsi];
        });
    });

    // Update 3D models if zoomed in
    if (ship3dEnabled && typeof updateShip3dModels === 'function') {
        updateShip3dModels(ships);
    }

    // 2D mode Leaflet marker update — suppressed in 사고(hazard) mode, which hides AIS.
    if (currentMapMode === '2d' && leafletMap &&
        !(window.isHazardZonesActive && window.isHazardZonesActive())) {
        var newMarkersByType = {};
        ships.forEach(function(ship) {
            var type = ship.type || 'other';
            var entry = leafletShipMarkers[ship.mmsi];

            if (entry) {
                // Skip setLatLng if position unchanged
                if (entry._prevLat !== ship.lat || entry._prevLng !== ship.lng) {
                    entry._prevLat = ship.lat;
                    entry._prevLng = ship.lng;
                    entry.marker.setLatLng([ship.lat, ship.lng]);
                }
                // Re-point the arrow if the heading changed (setLatLng already
                // redraws; only redraw separately when position held but course moved)
                var hdg = ShipMarkerStyle.headingDeg(ship), mv = ShipMarkerStyle.isMoving(ship);
                if ((entry._prevHeading !== hdg || entry._prevMoving !== mv) && entry.marker.setHeading) {
                    entry._prevHeading = hdg;
                    entry._prevMoving = mv;
                    entry.marker.setHeading(hdg, mv);   // 정지면 원
                }
            } else {
                var color = SHIP_COLORS[type] || '#6b7280';
                var marker = makeShipArrowMarker(ship, color);

                marker.bindTooltip(ship.name || 'Unknown', {
                    className: 'ship-tooltip-2d',
                    direction: 'top',
                    offset: [0, -6]
                });

                marker.on('click', function() {
                    showShipInfo(ship.mmsi);
                    selectedProximityMmsi = ship.mmsi;
                    updateProximity();
                });

                if (!leafletShipLayerGroups[type]) {
                    leafletShipLayerGroups[type] = L.layerGroup();
                    var cb = document.getElementById('filter-' + type);
                    if (!cb || cb.checked) {
                        leafletShipLayerGroups[type].addTo(leafletMap);
                    }
                }
                if (!newMarkersByType[type]) newMarkersByType[type] = [];
                newMarkersByType[type].push(marker);
                leafletShipMarkers[ship.mmsi] = { marker: marker, type: type, _prevLat: ship.lat, _prevLng: ship.lng, _prevHeading: ship.heading };
            }
        });

        // 새 마커를 타입별로 배치 추가 — 맵에서 분리 후 추가하고 다시 붙임 (Canvas 재렌더 1회)
        Object.keys(newMarkersByType).forEach(function(type) {
            var group = leafletShipLayerGroups[type];
            if (group) {
                var wasOnMap = leafletMap.hasLayer(group);
                if (wasOnMap) leafletMap.removeLayer(group);
                var layers = newMarkersByType[type];
                for (var i = 0; i < layers.length; i++) {
                    group.addLayer(layers[i]);
                }
                if (wasOnMap) group.addTo(leafletMap);
            }
        });

        var currentMmsis = new Set(ships.map(function(s) { return String(s.mmsi); }));
        Object.keys(leafletShipMarkers).forEach(function(mmsi) {
            if (!currentMmsis.has(String(mmsi))) {
                var entry = leafletShipMarkers[mmsi];
                if (entry && leafletShipLayerGroups[entry.type]) {
                    leafletShipLayerGroups[entry.type].removeLayer(entry.marker);
                }
                delete leafletShipMarkers[mmsi];
            }
        });
    }

    // requestRenderMode: 데이터 변경 후 Cesium에 렌더 요청
    if (viewer && viewer.scene) viewer.scene.requestRender();
}

function showAircraftInfo(icao24) {
    var ac = aircraftDataMap[icao24] || aircraftDataMap[String(icao24)];
    if (!ac) return;
    var panel = document.getElementById('shipInfoPanel') || document.getElementById('ship-info');
    if (!panel) return;

    var type = ac.category || 'other';
    var color = (typeof AIRCRAFT_COLORS !== 'undefined' && AIRCRAFT_COLORS[type]) ? AIRCRAFT_COLORS[type] : '#5b8ef5';
    var altM = ac.altitude != null ? ac.altitude : null;
    var altFt = altM != null ? Math.round(altM * 3.281) : null;
    var velMs = ac.velocity != null ? ac.velocity : null;
    var velKmh = velMs != null ? Math.round(velMs * 3.6) : null;
    var velKts = velMs != null ? Math.round(velMs * 1.944) : null;

    var html = '<div style="border-left: 4px solid ' + color + '; padding-left: 10px;">'
        + '<div style="font-size:13px; font-weight:700; color:' + color + '; margin-bottom:6px;">&#9992; ' + (ac.callsign || ac.icao24 || 'Unknown') + '</div>'
        + '<table style="width:100%; font-size:11px; border-collapse:collapse;">'
        + '<tr><td style="color:#9ca3af; padding:2px 0;">ICAO24</td><td>' + (ac.icao24 || '-') + '</td></tr>'
        + '<tr><td style="color:#9ca3af; padding:2px 0;">Category</td><td>' + type + '</td></tr>'
        + '<tr><td style="color:#9ca3af; padding:2px 0;">Altitude</td><td>' + (altM != null ? altM + ' m / ' + altFt + ' ft' : '-') + '</td></tr>'
        + '<tr><td style="color:#9ca3af; padding:2px 0;">Speed</td><td>' + (velKmh != null ? velKmh + ' km/h / ' + velKts + ' kts' : '-') + '</td></tr>'
        + '<tr><td style="color:#9ca3af; padding:2px 0;">Heading</td><td>' + (ac.heading != null ? ac.heading + '°' : '-') + '</td></tr>'
        + '<tr><td style="color:#9ca3af; padding:2px 0;">Vertical Rate</td><td>' + (ac.vertical_rate != null ? ac.vertical_rate + ' m/s' : '-') + '</td></tr>'
        + '<tr><td style="color:#9ca3af; padding:2px 0;">Country</td><td>' + (ac.origin_country || '-') + '</td></tr>'
        + '</table>'
        + '</div>';

    panel.innerHTML = html;
    panel.style.display = 'block';
}
window.showAircraftInfo = showAircraftInfo;

function updateAircraftLayer(aircraft) {
    var byType = {};
    AIRCRAFT_TYPES.forEach(function(t) { byType[t] = []; });

    aircraft.forEach(function(ac) {
        var type = ac.category || 'other';
        if (byType[type]) byType[type].push(ac);
        else byType['other'].push(ac);
    });

    var west = -180, east = 180, south = -90, north = 90;

    if (currentMapMode === '2d' && leafletMap) {
        var bounds = leafletMap.getBounds();
        var buffer = 0.5;
        west = bounds.getWest() - buffer;
        east = bounds.getEast() + buffer;
        south = bounds.getSouth() - buffer;
        north = bounds.getNorth() + buffer;
    } else if (typeof viewer !== 'undefined') {
        var cameraRect = viewer.camera.computeViewRectangle();
        if (cameraRect) {
            var buffer = 0.5;
            west = Cesium.Math.toDegrees(cameraRect.west) - buffer;
            east = Cesium.Math.toDegrees(cameraRect.east) + buffer;
            south = Cesium.Math.toDegrees(cameraRect.south) - buffer;
            north = Cesium.Math.toDegrees(cameraRect.north) + buffer;
        }
    }

    var MAX_AC_PER_TYPE = 400;

    // Cesium 3D mode
    if (currentMapMode !== '2d' && typeof viewer !== 'undefined') {
        AIRCRAFT_TYPES.forEach(function(type) {
            var billboards = aircraftBillboards[type];
            var labels = aircraftLabels[type];
            if (!billboards || !labels) return;

            var typeAircraft = byType[type];
            var seenIcao24s = new Set();
            var typeRenderedCount = 0;

            typeAircraft.forEach(function(ac) {
                if (typeRenderedCount >= MAX_AC_PER_TYPE) return;
                if (ac.lng < west || ac.lng > east || ac.lat < south || ac.lat > north) return;

                typeRenderedCount++;
                seenIcao24s.add(String(ac.icao24));

                var alt = ac.altitude != null ? ac.altitude : 0;
                var position = Cesium.Cartesian3.fromDegrees(ac.lng, ac.lat, alt);

                var acHeading = Cesium.Math.toRadians(-(ac.heading || 0));
                var acSurfaceNormal = Cesium.Ellipsoid.WGS84.geodeticSurfaceNormal(
                    Cesium.Cartesian3.fromDegrees(ac.lng, ac.lat)
                );

                var acKey = String(ac.icao24);
                var existingBb = aircraftBillboardMap[acKey];
                if (existingBb) {
                    var prevAc = existingBb._prevPos;
                    if (prevAc && prevAc[0] === ac.lng && prevAc[1] === ac.lat && prevAc[2] === alt && prevAc[3] === (ac.heading || 0)) {
                        // No change — skip
                    } else {
                        existingBb._prevPos = [ac.lng, ac.lat, alt, ac.heading || 0];
                        existingBb.position = position;
                        existingBb.rotation = acHeading;
                        existingBb.alignedAxis = acSurfaceNormal;
                    }
                    var existingLabel = aircraftLabelMap[acKey];
                    if (existingLabel) {
                        if (!prevAc || prevAc[0] !== ac.lng || prevAc[1] !== ac.lat || prevAc[2] !== alt) {
                            existingLabel.position = position;
                        }
                        if (ac.callsign && existingLabel.text !== ac.callsign) {
                            existingLabel.text = ac.callsign;
                        }
                    }
                } else {
                    var bb = billboards.add({
                        position: position,
                        image: getAircraftIcon(AIRCRAFT_COLORS[type] || '#5b8ef5', type),
                        width: 18,
                        height: 20,
                        rotation: acHeading,
                        alignedAxis: acSurfaceNormal,
                        scaleByDistance: new Cesium.NearFarScalar(5e5, 1.6, 1.5e7, 0.6),
                        disableDepthTestDistance: 5e6
                    });
                    bb._icao24 = ac.icao24;
                    bb._isAircraft = true;
                    bb._acType = type;
                    aircraftBillboardMap[String(ac.icao24)] = bb;

                    var lbl = labels.add({
                        position: position,
                        text: ac.callsign || '',
                        font: '10px Pretendard Variable, Inter, sans-serif',
                        fillColor: Cesium.Color.fromCssColorString(AIRCRAFT_COLORS[type] || '#5b8ef5'),
                        outlineColor: Cesium.Color.BLACK,
                        outlineWidth: 3,
                        style: Cesium.LabelStyle.FILL_AND_OUTLINE,
                        pixelOffset: new Cesium.Cartesian2(0, -18),
                        scaleByDistance: new Cesium.NearFarScalar(5e5, 1.0, 5e6, 0.4),
                        distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 2e6),
                        disableDepthTestDistance: 5e6
                    });
                    lbl._icao24 = ac.icao24;
                    aircraftLabelMap[String(ac.icao24)] = lbl;
                }
            });

            // Remove stale aircraft
            var toRemoveIcao24s = [];
            for (var icao24 in aircraftBillboardMap) {
                var bb = aircraftBillboardMap[icao24];
                if (bb._acType === type && !seenIcao24s.has(icao24)) {
                    toRemoveIcao24s.push(icao24);
                }
            }
            toRemoveIcao24s.forEach(function(icao24) {
                billboards.remove(aircraftBillboardMap[icao24]);
                labels.remove(aircraftLabelMap[icao24]);
                delete aircraftBillboardMap[icao24];
                delete aircraftLabelMap[icao24];
            });
        });
    }

    // Leaflet 2D mode
    if (currentMapMode === '2d' && leafletMap) {
        var newAcMarkersByType = {};
        aircraft.forEach(function(ac) {
            var type = ac.category || 'other';
            var entry = leafletAircraftMarkers[ac.icao24];

            if (entry) {
                // Skip setLatLng if position unchanged
                if (entry._prevLat !== ac.lat || entry._prevLng !== ac.lng) {
                    entry._prevLat = ac.lat;
                    entry._prevLng = ac.lng;
                    entry.marker.setLatLng([ac.lat, ac.lng]);
                }
                // Only update icon if heading actually changed
                var newH = ac.heading || 0;
                if (entry._lastHeading !== newH) {
                    entry._lastHeading = newH;
                    var uColor = (typeof AIRCRAFT_COLORS !== 'undefined' && AIRCRAFT_COLORS[type]) ? AIRCRAFT_COLORS[type] : '#5b8ef5';
                    entry.marker.setIcon(L.divIcon({
                        className: 'aircraft-icon-2d',
                        html: '<svg viewBox="0 0 32 32" width="14" height="14" style="transform:rotate(' + newH + 'deg);filter:drop-shadow(0 0 2px rgba(0,0,0,0.6));">' +
                              '<path d="M16,2 L18,8 L30,17 L30,19 L18,15 L18,26 L22,30 L22,31 L16,29 L10,31 L10,30 L14,26 L14,15 L2,19 L2,17 L14,8 Z" ' +
                              'fill="' + uColor + '" stroke="#000" stroke-width="0.5"/></svg>',
                        iconSize: [14, 14],
                        iconAnchor: [7, 7]
                    }));
                }
            } else {
                var color = (typeof AIRCRAFT_COLORS !== 'undefined' && AIRCRAFT_COLORS[type]) ? AIRCRAFT_COLORS[type] : '#5b8ef5';
                var _acHeading = ac.heading || 0;
                var acIcon = L.divIcon({
                    className: 'aircraft-icon-2d',
                    html: '<svg viewBox="0 0 32 32" width="14" height="14" style="transform:rotate(' + _acHeading + 'deg);filter:drop-shadow(0 0 2px rgba(0,0,0,0.6));">' +
                          '<path d="M16,2 L18,8 L30,17 L30,19 L18,15 L18,26 L22,30 L22,31 L16,29 L10,31 L10,30 L14,26 L14,15 L2,19 L2,17 L14,8 Z" ' +
                          'fill="' + color + '" stroke="#000" stroke-width="0.5"/></svg>',
                    iconSize: [14, 14],
                    iconAnchor: [7, 7]
                });
                var marker = L.marker([ac.lat, ac.lng], { icon: acIcon });

                marker.bindTooltip(ac.callsign || ac.icao24 || 'Unknown', {
                    className: 'ship-tooltip-2d',
                    direction: 'top',
                    offset: [0, -5]
                });

                marker.on('click', function() {
                    showAircraftInfo(ac.icao24);
                });

                if (!leafletAircraftLayerGroups[type]) {
                    leafletAircraftLayerGroups[type] = L.layerGroup();
                    var cb = document.getElementById('filter-ac-' + type);
                    if (!cb || cb.checked) {
                        leafletAircraftLayerGroups[type].addTo(leafletMap);
                    }
                }
                if (!newAcMarkersByType[type]) newAcMarkersByType[type] = [];
                newAcMarkersByType[type].push(marker);
                leafletAircraftMarkers[ac.icao24] = { marker: marker, type: type };
            }
        });

        Object.keys(newAcMarkersByType).forEach(function(type) {
            var group = leafletAircraftLayerGroups[type];
            if (group) {
                var wasOnMap = leafletMap.hasLayer(group);
                if (wasOnMap) leafletMap.removeLayer(group);
                var layers = newAcMarkersByType[type];
                for (var i = 0; i < layers.length; i++) {
                    group.addLayer(layers[i]);
                }
                if (wasOnMap) group.addTo(leafletMap);
            }
        });

        var currentIcao24s = new Set(aircraft.map(function(ac) { return String(ac.icao24); }));
        Object.keys(leafletAircraftMarkers).forEach(function(icao24) {
            if (!currentIcao24s.has(String(icao24))) {
                var entry = leafletAircraftMarkers[icao24];
                if (entry && leafletAircraftLayerGroups[entry.type]) {
                    leafletAircraftLayerGroups[entry.type].removeLayer(entry.marker);
                }
                delete leafletAircraftMarkers[icao24];
            }
        });

    }

    if (viewer && viewer.scene) viewer.scene.requestRender();
}
window.updateAircraftLayer = updateAircraftLayer;

var ws;
var _wsReconnectDelay = 300;          // ms — first retry is fast so cold-start is barely visible
var _WS_RECONNECT_MAX = 5000;         // exponential backoff cap
function initWebSocket() {
    var protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    var wsUrl = protocol + '//' + window.location.host + '/api/v1/ws/ships';

    console.log("Connecting to WebSocket:", wsUrl);
    ws = new WebSocket(wsUrl);

    ws.onopen = function() {
        console.log("WebSocket connected!");
        _wsReconnectDelay = 300;       // reset backoff on successful open
        EventBus.emit('ws:status', 'connected');
        TopBar.status('ws', null);
        if (Intro.active()) Intro.setStatus('AIS 데이터 수신 대기');
    };

    ws.onmessage = function(event) {
        if (timeMode !== 'live') return;

        try {
            var data = JSON.parse(event.data);
            if (data.type === "ships_update") {
                // Measure latency from server timestamp
                if (data.server_time_ms) {
                    var latency = Date.now() - data.server_time_ms;
                    if (latency >= 0 && latency < 10000) {
                        _lastLatencyMs = latency;
                        if (typeof BottomBar !== 'undefined') {
                            BottomBar.updateValue('headerLatency', latency);
                        }
                        var latEl = document.getElementById('headerLatency');
                        if (latEl) {
                            latEl.classList.toggle('latency-warn', latency >= 300 && latency < 1000);
                            latEl.classList.toggle('latency-bad', latency >= 1000);
                        }
                    }
                }

                _lastShipsData = data.ships || [];

                // feed_status 를 'ships:updated' 구독자(로딩창 narration)가 읽도록 먼저 저장
                window._lastFeedStatus = data.feed_status || 'live';
                window._lastSnapshotTimeMs = data.snapshot_time_ms;

                // DataService handles state + emits 'ships:updated'
                DataService.updateShips(_lastShipsData);

                if (data.timestamp) {
                    var updated = new Date(data.timestamp);
                    var kst = new Date(updated.getTime() + 9 * 60 * 60 * 1000);
                    document.getElementById('last-update').textContent = kst.toISOString().substring(11, 19);
                }

                _lastWsReceived = Date.now();
                updateFeedBanner(data.feed_status || 'live', data.snapshot_time_ms);
            }
            else if (data.type === "aircraft_update") {
                // DataService handles state + emits 'aircraft:updated'
                DataService.updateAircraft(data.aircraft || []);
            }
        } catch (error) {
            console.error("Error parsing WebSocket message:", error);
        }
    };

    ws.onerror = function(error) {
        console.error("WebSocket error:", error);
        EventBus.emit('ws:status', 'disconnected');
    };

    ws.onclose = function() {
        console.log("WebSocket closed. Reconnecting in " + _wsReconnectDelay + "ms...");
        EventBus.emit('ws:status', 'connecting');
        // 세션 중 끊김은 화면을 덮지 않고 상단 알약으로 (첫 실행 장면 중이면 그 장면이 상태를 말한다)
        if (!(typeof Intro !== 'undefined' && Intro.active())) TopBar.status('ws', '재연결 중…', 'caution');
        if (currentMapMode === '2d' && leafletMap) {
            Object.values(leafletShipMarkers).forEach(function(m) { m.setStyle({ opacity: 0.3, fillOpacity: 0.3 }); });
        }
        setTimeout(initWebSocket, _wsReconnectDelay);
        _wsReconnectDelay = Math.min(_wsReconnectDelay * 2, _WS_RECONNECT_MAX);
    };
}
window.initWebSocket = initWebSocket;

// ── WS connection status LED ──
// Freshness first (stale link = amber/red), then latency thresholds:
// <300ms green, <1s amber, >=1s red — matches the latency text color.
var _lastWsReceived = 0;
var _lastLatencyMs = -1;

setInterval(function() {
    var ago = _lastWsReceived ? Math.round((Date.now() - _lastWsReceived) / 1000) : 999;
    var led = document.getElementById('headerWsLed');
    if (led) {
        var cls;
        if (ago > 15) cls = 'disconnected';
        else if (ago > 5) cls = 'connecting';
        else if (_lastLatencyMs >= 1000) cls = 'connected latency-bad';
        else if (_lastLatencyMs >= 300) cls = 'connected latency-warn';
        else cls = 'connected';
        led.className = 'ws-led ' + cls;
    }
}, 1000);

// ── EventBus Subscribers ──

EventBus.on('ships:updated', function(data) {
    var ships = data.ships;
    var feedStatus = window._lastFeedStatus || 'live';
    TopBar.status('waiting', null);   // 데이터가 왔다

    // 첫 실행 장면: 상태 줄을 바꾸고 착지. 끊김(스냅샷·대기)이면 읽을 시간을 준다
    // (예전 피드백: 1.1초는 못 읽음 → 2.8초). 착지 뒤엔 상단 알약이 계속 말한다.
    if (Intro.active()) {
        Intro.setStatus(Intro.statusText('received', {
            count: ships.length, feedStatus: feedStatus, snapshotMs: window._lastSnapshotTimeMs
        }));
        if (feedStatus === 'live') Intro.finish();
        else setTimeout(Intro.finish, 2800);
    }

    var isFirstLoad2d = Object.keys(leafletShipMarkers).length === 0 && currentMapMode === '2d';
    if (isFirstLoad2d) {
        TopBar.status('render2d', '2D 지도 그리는 중…', 'info');
        requestAnimationFrame(function() {
            setTimeout(function() {
                updateShipsLayer(ships);
                TopBar.status('render2d', null);
            }, 0);
        });
    } else {
        updateShipsLayer(ships);
    }

    // Ship type distribution chart
    if (typeof updateShipTypeChart === 'function') updateShipTypeChart(ships);

    // Proximity refresh (throttled)
    if (selectedProximityMmsi) {
        var now = Date.now();
        if (now - lastProximityUpdate >= PROXIMITY_THROTTLE_MS) {
            lastProximityUpdate = now;
            updateProximity();
        }
    }
});

EventBus.on('aircraft:updated', function(data) {
    updateAircraftLayer(data.aircraft);
});

EventBus.on('ws:status', function(status) {
    if (typeof setWsStatus === 'function') setWsStatus(status);
});

// ── Ship Highlight (targeting reticle on navigation) ──
var _highlightEntity = null;
var _highlightTimer = null;
var _highlightStartTime = null;
var _highlightMmsi = null;
var _highlightUpdateInterval = null;

// Generate square bracket targeting reticle SVG
var _reticleImageCache = null;
function _getReticleImage() {
    if (_reticleImageCache) return _reticleImageCache;
    var size = 64;
    var corner = 16;
    var pad = 4;
    var c = document.createElement('canvas');
    c.width = size; c.height = size;
    var ctx = c.getContext('2d');
    ctx.strokeStyle = '#2f6fed';
    ctx.lineWidth = 2.5;
    ctx.shadowColor = '#2f6fed';
    ctx.shadowBlur = 6;

    // Top-left corner
    ctx.beginPath();
    ctx.moveTo(pad, pad + corner);
    ctx.lineTo(pad, pad);
    ctx.lineTo(pad + corner, pad);
    ctx.stroke();

    // Top-right corner
    ctx.beginPath();
    ctx.moveTo(size - pad - corner, pad);
    ctx.lineTo(size - pad, pad);
    ctx.lineTo(size - pad, pad + corner);
    ctx.stroke();

    // Bottom-right corner
    ctx.beginPath();
    ctx.moveTo(size - pad, size - pad - corner);
    ctx.lineTo(size - pad, size - pad);
    ctx.lineTo(size - pad - corner, size - pad);
    ctx.stroke();

    // Bottom-left corner
    ctx.beginPath();
    ctx.moveTo(pad + corner, size - pad);
    ctx.lineTo(pad, size - pad);
    ctx.lineTo(pad, size - pad - corner);
    ctx.stroke();

    _reticleImageCache = c.toDataURL();
    return _reticleImageCache;
}

function highlightShip(mmsi) {
    clearShipHighlight();

    var ship = shipDataMap[mmsi] || shipDataMap[String(mmsi)];
    if (!ship || !ship.lat || !ship.lng) return;

    _highlightStartTime = Date.now();
    _highlightMmsi = mmsi;

    var position = Cesium.Cartesian3.fromDegrees(ship.lng, ship.lat);

    _highlightEntity = viewer.entities.add({
        position: position,
        billboard: {
            image: _getReticleImage(),
            width: 52,
            height: 52,
            color: new Cesium.CallbackProperty(function() {
                var elapsed = (Date.now() - _highlightStartTime) / 1000;
                var alpha = 0.6 + 0.4 * Math.sin(elapsed * 4);
                return Cesium.Color.WHITE.withAlpha(alpha);
            }, false),
            pixelOffset: new Cesium.Cartesian2(0, 0),
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
            scaleByDistance: new Cesium.NearFarScalar(1e3, 1.2, 5e6, 0.8)
        }
    });

    // Follow ship position updates
    _highlightUpdateInterval = setInterval(function() {
        if (!_highlightEntity || !_highlightMmsi) return;
        var s = shipDataMap[_highlightMmsi] || shipDataMap[String(_highlightMmsi)];
        if (s && s.lat && s.lng) {
            _highlightEntity.position = Cesium.Cartesian3.fromDegrees(s.lng, s.lat);
        }
    }, 1000);
}
window.highlightShip = highlightShip;

function clearShipHighlight() {
    if (_highlightEntity) {
        viewer.entities.remove(_highlightEntity);
        _highlightEntity = null;
    }
    if (_highlightTimer) {
        clearTimeout(_highlightTimer);
        _highlightTimer = null;
    }
    if (_highlightUpdateInterval) {
        clearInterval(_highlightUpdateInterval);
        _highlightUpdateInterval = null;
    }
    _highlightStartTime = null;
    _highlightMmsi = null;
}
window.clearShipHighlight = clearShipHighlight;

// ── AIS 피드 상태 배너 (live → 숨김 / fallback → 앰버 / down → 레드) ──
function updateFeedBanner(status, snapshotTimeMs) {
    // 라이브 전용 도구(충돌/피드) 비활성 표시 토글 — 표현은 CSS(.feed-degraded)가 담당
    var appLayout = document.getElementById('app-layout');
    if (appLayout) appLayout.classList.toggle('feed-degraded', status !== 'live');

    // 가로 배너 대신 상단 금색 알약 — 회복될 때까지 계속 떠 있다(닫기 없음)
    if (status === 'fallback') {
        var stamp = '';
        if (snapshotTimeMs) {
            var kst = new Date(snapshotTimeMs + 9 * 60 * 60 * 1000);
            var nowKst = new Date(Date.now() + 9 * 60 * 60 * 1000);
            var sameDay = kst.toISOString().substring(0, 10) === nowKst.toISOString().substring(0, 10);
            // 오늘 데이터면 시:분만, 며칠 지난 스냅샷이면 날짜까지 — 오래된 걸 오늘로 오해 방지.
            stamp = sameDay
                ? kst.toISOString().substring(11, 16)
                : kst.toISOString().substring(5, 16).replace('T', ' ');
        }
        TopBar.status('feed', '실시간 끊김 · ' + (stamp ? stamp + ' ' : '') + '스냅샷', 'caution');
    } else if (status === 'down') {
        TopBar.status('feed', 'AIS 피드 대기 중 · 재연결 시도', 'caution');
    } else {
        TopBar.status('feed', null);  // live
    }
}
window.updateFeedBanner = updateFeedBanner;
