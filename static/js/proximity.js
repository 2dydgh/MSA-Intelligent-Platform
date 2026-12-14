// ── Maritime OSINT Sentry — Vessel Proximity & CPA ──

function _showCollisionToast(title, message) {
    var container = document.getElementById('mapArea') || document.body;
    var el = document.createElement('div');
    el.className = 'map-toast';
    el.innerHTML = '<div>' + title + '</div><small>' + message + '</small>';
    container.appendChild(el);
    requestAnimationFrame(function() { el.classList.add('show'); });
    setTimeout(function() {
        el.classList.remove('show');
        setTimeout(function() { el.remove(); }, 320);
    }, 4000);
}
window._showCollisionToast = _showCollisionToast;

/**
 * Haversine distance between two points in decimal degrees.
 * Returns distance in nautical miles.
 */
function haversineNm(lat1, lon1, lat2, lon2) {
    var R = 3440.065;
    var toRad = Math.PI / 180;
    var dLat = (lat2 - lat1) * toRad;
    var dLon = (lon2 - lon1) * toRad;
    var a = Math.sin(dLat / 2) ** 2 +
        Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) *
        Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
}
window.haversineNm = haversineNm;

/**
 * Project a position forward along a bearing (COG) by a given distance.
 * Returns {lat, lng} in degrees.
 */
function projectPosition(lat, lng, cogDeg, distNm) {
    var R = 3440.065;
    var toRad = Math.PI / 180;
    var toDeg = 180 / Math.PI;
    var lat1 = lat * toRad;
    var lon1 = lng * toRad;
    var brng = cogDeg * toRad;
    var d = distNm / R;
    var lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(brng));
    var lon2 = lon1 + Math.atan2(Math.sin(brng) * Math.sin(d) * Math.cos(lat1),
        Math.cos(d) - Math.sin(lat1) * Math.sin(lat2));
    return { lat: lat2 * toDeg, lng: lon2 * toDeg };
}
window.projectPosition = projectPosition;

/**
 * Compute CPA (Closest Point of Approach) position and time.
 */
function computeCpa(shipA, shipB) {
    var toRad = Math.PI / 180;
    var nmPerDeg = 60;
    var sogA = shipA.sog || 0, cogA = (shipA.cog || 0) * toRad;
    var sogB = shipB.sog || 0, cogB = (shipB.cog || 0) * toRad;
    var vxA = (sogA / 60) * Math.sin(cogA), vyA = (sogA / 60) * Math.cos(cogA);
    var vxB = (sogB / 60) * Math.sin(cogB), vyB = (sogB / 60) * Math.cos(cogB);
    var dLat = (shipB.lat - shipA.lat) * nmPerDeg;
    var dLng = (shipB.lng - shipA.lng) * nmPerDeg * Math.cos(((shipA.lat + shipB.lat) / 2) * toRad);
    var dvx = vxB - vxA, dvy = vyB - vyA;
    var v2 = dvx * dvx + dvy * dvy;
    if (v2 < 1e-10) {
        return { lat: (shipA.lat + shipB.lat) / 2, lng: (shipA.lng + shipB.lng) / 2, tcpaMin: 0, dcpaNm: Math.sqrt(dLat * dLat + dLng * dLng) };
    }
    var tcpa = -(dLat * dvy + dLng * dvx) / v2;
    var tcpaMin = Math.max(tcpa, 0);
    var cpaA = projectPosition(shipA.lat, shipA.lng, shipA.cog || 0, (sogA / 60) * tcpaMin);
    var cpaB = projectPosition(shipB.lat, shipB.lng, shipB.cog || 0, (sogB / 60) * tcpaMin);
    var dcpaNm = haversineNm(cpaA.lat, cpaA.lng, cpaB.lat, cpaB.lng);
    return {
        lat: (cpaA.lat + cpaB.lat) / 2,
        lng: (cpaA.lng + cpaB.lng) / 2,
        tcpaMin: tcpaMin, dcpaNm: dcpaNm
    };
}
window.computeCpa = computeCpa;

/**
 * Find nearby vessels within radius, sorted by distance, max count.
 */
function findNearbyVesselsCandidates(mmsi, radiusNm, maxCount) {
    var selected = shipDataMap[mmsi];
    if (!selected || !isFinite(selected.lat) || !isFinite(selected.lng)) return { selected: null, results: [] };

    var results = [];
    for (var key in shipDataMap) {
        if (key == mmsi) continue;
        var vessel = shipDataMap[key];
        if (!latestWsShipsMmsis.has(vessel.mmsi)) continue;
        if (!isFinite(vessel.lat) || !isFinite(vessel.lng)) continue;

        var dist = haversineNm(selected.lat, selected.lng, vessel.lat, vessel.lng);
        if (dist <= radiusNm) {
            results.push({
                mmsi: vessel.mmsi,
                name: vessel.name || 'UNKNOWN',
                distance: dist,
                lat: vessel.lat,
                lng: vessel.lng
            });
        }
    }

    results.sort(function(a, b) { return a.distance - b.distance; });
    return { selected: selected, results: results.slice(0, maxCount) };
}

// Land obstruction cache
var _landCache = new Map();
var LAND_CACHE_TTL_MS = 30000;

async function findNearbyVessels(mmsi, radiusNm, maxCount) {
    var result = findNearbyVesselsCandidates(mmsi, radiusNm, maxCount);
    var selected = result.selected;
    var results = result.results;
    if (!selected || results.length === 0) return results;

    var now = Date.now();
    var unchecked = [];
    var uncheckedIdx = [];

    for (var i = 0; i < results.length; i++) {
        var key = mmsi < results[i].mmsi
            ? mmsi + ':' + results[i].mmsi
            : results[i].mmsi + ':' + mmsi;
        var cached = _landCache.get(key);
        if (cached && (now - cached.ts) < LAND_CACHE_TTL_MS) {
            continue;
        }
        unchecked.push(results[i]);
        uncheckedIdx.push(i);
    }

    if (unchecked.length > 0) {
        try {
            var pairs = unchecked.map(function(nv) {
                return {
                    lat1: selected.lat, lon1: selected.lng,
                    lat2: nv.lat, lon2: nv.lng
                };
            });
            var resp = await fetch('/api/v1/collision/land-check-batch', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(pairs)
            });
            if (resp.ok) {
                var data = await resp.json();
                var blocked = data.results;
                for (var j = 0; j < unchecked.length; j++) {
                    var key = mmsi < unchecked[j].mmsi
                        ? mmsi + ':' + unchecked[j].mmsi
                        : unchecked[j].mmsi + ':' + mmsi;
                    _landCache.set(key, { blocked: blocked[j], ts: now });
                }
            }
        } catch (e) {
            console.warn('Land check failed, showing all:', e);
        }
    }

    return results.filter(function(nv) {
        var key = mmsi < nv.mmsi
            ? mmsi + ':' + nv.mmsi
            : nv.mmsi + ':' + mmsi;
        var cached = _landCache.get(key);
        return !cached || !cached.blocked;
    });
}

function proximityColor(distNm) {
    // 중립 색상 — 가까울수록 약간 밝게, 위험 표시는 risk 매칭으로만
    if (distNm < 2) return { css: '#94a3b8', cesium: Cesium.Color.fromCssColorString('#94a3b8') };
    if (distNm < 5) return { css: '#64748b', cesium: Cesium.Color.fromCssColorString('#64748b') };
    return { css: '#475569', cesium: Cesium.Color.fromCssColorString('#475569') };
}
window.proximityColor = proximityColor;

function mlRiskColor(riskLevel) {
    var css = ML_RISK_COLORS[riskLevel] || '#10b981';
    return { css: css, cesium: Cesium.Color.fromCssColorString(css) };
}
window.mlRiskColor = mlRiskColor;

/**
 * Enrich nearby vessels with ML risk levels from collision data.
 */
function enrichNearbyWithMlRisk(selectedMmsi, nearbyVessels) {
    var mlRisks = (collisionData.ml && collisionData.ml.risks) || [];
    var mlRiskMap = {};
    mlRisks.forEach(function(r) {
        if (r.ship_a.mmsi == selectedMmsi) {
            mlRiskMap[r.ship_b.mmsi] = r;
        } else if (r.ship_b.mmsi == selectedMmsi) {
            mlRiskMap[r.ship_a.mmsi] = r;
        }
    });

    var distRisks = (collisionData.distance && collisionData.distance.risks) || [];
    var distRiskMap = {};
    distRisks.forEach(function(r) {
        if (r.ship_a.mmsi == selectedMmsi) {
            distRiskMap[r.ship_b.mmsi] = r;
        } else if (r.ship_b.mmsi == selectedMmsi) {
            distRiskMap[r.ship_a.mmsi] = r;
        }
    });

    var DIST_SEVERITY_LABELS = { danger: '\uc704\ud5d8', caution: '\uacbd\uace0', warning: '\uc8fc\uc758' };

    nearbyVessels.forEach(function(nv) {
        var mlMatch = mlRiskMap[nv.mmsi];
        var distMatch = distRiskMap[nv.mmsi];
        if (mlMatch) {
            nv.mlRiskLevel = mlMatch.risk_level;
            nv.mlRiskLabel = mlMatch.risk_label || ML_RISK_LABELS[mlMatch.risk_level] || '';
        }
        if (distMatch) {
            nv.distSeverity = distMatch.severity;
            nv.distRiskLabel = DIST_SEVERITY_LABELS[distMatch.severity] || distMatch.severity;
        }
    });
}
window.enrichNearbyWithMlRisk = enrichNearbyWithMlRisk;

function renderProximityLines(selectedMmsi, nearbyVessels) {
    // Primitive Collections 클리어
    proximityLines.removeAll();
    proximityLabels.removeAll();
    proximityCogLines.removeAll();
    proximityCpaPoints.removeAll();
    proximityCpaLabels.removeAll();
    if (proximityDataSource) proximityDataSource.entities.removeAll();
    proximityMap = {};

    // 2D Leaflet 클리어 (기존 로직 유지)
    if (currentMapMode === '2d' && leafletMap) {
        Object.values(leafletCollisionLines).forEach(function(l) { leafletMap.removeLayer(l); });
        leafletCollisionLines = {};
    }

    var selected = shipDataMap[selectedMmsi] || shipDataMap[String(selectedMmsi)];
    if (nearbyVessels.length === 0) { console.warn('[proximity] renderLines: empty nearbyVessels'); return; }
    if (!selected) console.warn('[proximity] renderLines: selected ship NOT in shipDataMap, mmsi=', selectedMmsi);

    var closestMmsi = nearbyVessels[0].mmsi;
    var _linesAdded = 0;

    var DIST_SEV_COLORS = { danger: SEV.danger, caution: '#ec7a2c', warning: '#d9a441' };

    nearbyVessels.forEach(function(nv) {
        var isCollisionTarget = collisionTargetMmsi != null && (nv.mmsi == collisionTargetMmsi);
        var isMlPair = nv.mlRiskLevel != null && nv.mlRiskLevel > 0;
        var isDistPair = nv.distSeverity != null;
        var isRiskPair = isMlPair || isDistPair;

        var color;
        if (isMlPair) {
            color = mlRiskColor(nv.mlRiskLevel);
        } else if (isDistPair) {
            var dc = DIST_SEV_COLORS[nv.distSeverity] || '#ec7a2c';
            color = { css: dc, cesium: Cesium.Color.fromCssColorString(dc) };
        } else if (isCollisionTarget) {
            color = { css: SEV.danger, cesium: Cesium.Color.fromCssColorString(SEV.danger) };
        } else {
            color = proximityColor(nv.distance);
        }
        var isHighlight = isRiskPair || isCollisionTarget;
        var showCollisionViz = isRiskPair || isCollisionTarget;

        // shipDataMap 우선, 없으면 nv에 포함된 좌표를 fallback으로 사용
        var sel = selected || (nv._selData ? nv._selData : null);
        var tgt = shipDataMap[nv.mmsi] || shipDataMap[String(nv.mmsi)]
            || (nv.lat != null ? { lat: nv.lat, lng: nv.lng, sog: 0, cog: 0, name: '' } : null);
        if (!sel || !tgt) { console.warn('[proximity] renderLines skip: sel=', !!sel, 'tgt=', !!tgt, 'mmsi=', nv.mmsi); return; }
        if (!isFinite(sel.lat) || !isFinite(sel.lng) || !isFinite(tgt.lat) || !isFinite(tgt.lng)) { return; }

        // 근접 라인 — PolylineCollection (높이 10m, 해수면 바로 위)
        var lineWidth = isRiskPair ? 4 : isCollisionTarget ? 4 : 1.5;
        var lineColor = isHighlight ? color.cesium.withAlpha(0.8) : color.cesium.withAlpha(0.35);

        var line = proximityLines.add({
            positions: Cesium.Cartesian3.fromDegreesArrayHeights([
                sel.lng, sel.lat, 100, tgt.lng, tgt.lat, 100
            ]),
            width: lineWidth,
            material: Cesium.Material.fromType('Color', { color: lineColor })
        });
        _linesAdded++;

        // 거리 라벨
        var dist = haversineNm(sel.lat, sel.lng, tgt.lat, tgt.lng);
        var prefix = (isMlPair || isCollisionTarget) ? '\u26a0 ' : '';
        var label = proximityLabels.add({
            position: Cesium.Cartesian3.fromDegrees(
                (sel.lng + tgt.lng) / 2,
                (sel.lat + tgt.lat) / 2
            ),
            text: prefix + dist.toFixed(1) + ' nm',
            font: isCollisionTarget ? 'bold 14px JetBrains Mono, Pretendard Variable' : '12px JetBrains Mono, Pretendard Variable',
            fillColor: color.cesium,
            outlineColor: Cesium.Color.BLACK,
            outlineWidth: 3,
            style: Cesium.LabelStyle.FILL_AND_OUTLINE,
            pixelOffset: new Cesium.Cartesian2(0, -12),
            disableDepthTestDistance: Number.POSITIVE_INFINITY
        });

        var entry = { line: line, label: label };

        // 충돌 시각화 (COG + CPA)
        if (showCollisionViz) {
            // COG 프로젝션 — 선택 선박
            var selEnd = projectPosition(sel.lat, sel.lng, sel.cog || 0, Math.max((sel.sog || 0) / 60 * 10, 0.5));
            if (!isFinite(selEnd.lat) || !isFinite(selEnd.lng)) return;
            var cogSel = proximityCogLines.add({
                positions: Cesium.Cartesian3.fromDegreesArrayHeights([
                    sel.lng, sel.lat, 100, selEnd.lng, selEnd.lat, 100
                ]),
                width: 2,
                material: Cesium.Material.fromType('PolylineDash', {
                    color: color.cesium.withAlpha(0.7),
                    dashLength: 12.0
                })
            });

            // COG 프로젝션 — 대상 선박
            var tgtEnd = projectPosition(tgt.lat, tgt.lng, tgt.cog || 0, Math.max((tgt.sog || 0) / 60 * 10, 0.5));
            if (!isFinite(tgtEnd.lat) || !isFinite(tgtEnd.lng)) { entry.cogSel = cogSel; return; }
            var cogTgt = proximityCogLines.add({
                positions: Cesium.Cartesian3.fromDegreesArrayHeights([
                    tgt.lng, tgt.lat, 100, tgtEnd.lng, tgtEnd.lat, 100
                ]),
                width: 2,
                material: Cesium.Material.fromType('PolylineDash', {
                    color: color.cesium.withAlpha(0.7),
                    dashLength: 12.0
                })
            });

            entry.cogSel = cogSel;
            entry.cogTgt = cogTgt;

            // CPA 마커 + 라벨
            var cpa = computeCpa(sel, tgt);
            if (cpa && isFinite(cpa.lat) && isFinite(cpa.lng) && cpa.tcpaMin > 0 && cpa.tcpaMin < 60) {
                var cpaPoint = proximityCpaPoints.add({
                    position: Cesium.Cartesian3.fromDegrees(cpa.lng, cpa.lat),
                    pixelSize: 10,
                    color: color.cesium.withAlpha(0.9),
                    outlineColor: Cesium.Color.WHITE,
                    outlineWidth: 2,
                    disableDepthTestDistance: Number.POSITIVE_INFINITY
                });

                var cpaLabel = proximityCpaLabels.add({
                    position: Cesium.Cartesian3.fromDegrees(cpa.lng, cpa.lat),
                    text: 'CPA ' + cpa.dcpaNm.toFixed(2) + 'nm\n' + cpa.tcpaMin.toFixed(1) + 'min',
                    font: 'bold 11px JetBrains Mono, Pretendard Variable',
                    fillColor: Cesium.Color.WHITE,
                    outlineColor: Cesium.Color.BLACK,
                    outlineWidth: 3,
                    style: Cesium.LabelStyle.FILL_AND_OUTLINE,
                    pixelOffset: new Cesium.Cartesian2(0, -20),
                    disableDepthTestDistance: Number.POSITIVE_INFINITY,
                    showBackground: true,
                    backgroundColor: color.cesium.withAlpha(0.7)
                });

                entry.cpaPoint = cpaPoint;
                entry.cpaLabel = cpaLabel;
            }
        }

        proximityMap[nv.mmsi] = entry;
    });

    if (_linesAdded === 0 && nearbyVessels.length > 0) {
        console.warn('[proximity] renderLines: 0 lines added for', nearbyVessels.length, 'vessels! proximityLines.length=', proximityLines.length);
    } else {
        console.info('[proximity] renderLines:', _linesAdded, 'lines for', nearbyVessels.length, 'vessels');
    }

    // 2D 동기화
    if (currentMapMode === '2d') {
        setTimeout(function() { if (typeof syncProximityToLeaflet === 'function') syncProximityToLeaflet(); }, 50);
    }

    if (viewer && viewer.scene) viewer.scene.requestRender();
}
window.renderProximityLines = renderProximityLines;

var _nearbyModal = null;

function _buildNearbyRowsHtml(nearbyVessels) {
    return nearbyVessels.map(function(nv) {
        var isCollisionTarget = collisionTargetMmsi != null && (nv.mmsi == collisionTargetMmsi);
        var hasMlRisk = nv.mlRiskLevel != null && nv.mlRiskLevel > 0;
        var hasDistRisk = nv.distSeverity != null;

        var ML_RISK_BADGE = { 3: SEV.danger, 2: '#ec7a2c', 1: '#d9a441' };
        var DIST_RISK_BADGE = { danger: SEV.danger, caution: '#ec7a2c', warning: '#d9a441' };
        var mlBadgeColor = hasMlRisk ? (ML_RISK_BADGE[nv.mlRiskLevel] || ML_RISK_BADGE[1]) : null;
        var distBadgeColor = hasDistRisk ? (DIST_RISK_BADGE[nv.distSeverity] || DIST_RISK_BADGE['warning']) : null;

        // One severity signal: the left edge bar (neutral for plain vessels). The
        // badge carries the AI/CPA label; name + distance stay calm \u2014 no separate
        // dot, no \u26a0 prefix, no recoloured distance (was 5 redundant signals).
        var edgeColor = mlBadgeColor || distBadgeColor || (isCollisionTarget ? SEV.danger : 'rgba(255,255,255,0.12)');

        var mlBadge = hasMlRisk
            ? '<span class="collision-badge" style="color:' + mlBadgeColor + ';flex-shrink:0;"><span class="collision-dot" style="background:' + mlBadgeColor + '"></span>AI ' + nv.mlRiskLabel + '</span>'
            : '';
        var distBadge = hasDistRisk
            ? '<span class="collision-badge" style="color:' + distBadgeColor + ';flex-shrink:0;"><span class="collision-dot" style="background:' + distBadgeColor + '"></span>CPA ' + nv.distRiskLabel + '</span>'
            : '';

        return '<div class="nearby-row" data-mmsi="' + nv.mmsi + '" data-lat="' + nv.lat + '" data-lng="' + nv.lng + '" style="--row-sev:' + edgeColor + '">'
            + '<span class="nearby-name">' + nv.name + '</span>'
            + mlBadge + distBadge
            + '<span class="nearby-dist">' + nv.distance.toFixed(1) + ' nm</span>'
            + '</div>';
    }).join('');
}

function renderNearbyPanel(nearbyVessels) {
    // Empty list — close modal
    if (nearbyVessels.length === 0) {
        if (_nearbyModal && _nearbyModal.parentNode) {
            _nearbyModal.parentNode.removeChild(_nearbyModal);
            _nearbyModal = null;
        }
        return;
    }

    var hasMlMatches = nearbyVessels.some(function(nv) { return nv.mlRiskLevel != null && nv.mlRiskLevel > 0; });
    var rowsHtml = _buildNearbyRowsHtml(nearbyVessels);

    // If modal already exists, update content in-place (no flicker)
    if (_nearbyModal && _nearbyModal.parentNode) {
        var countEl = _nearbyModal.querySelector('.nearby-modal-count');
        if (countEl) countEl.textContent = nearbyVessels.length;
        var bodyEl = _nearbyModal.querySelector('.nearby-modal-body');
        if (bodyEl) bodyEl.innerHTML = rowsHtml;
        // Re-bind row clicks
        _nearbyModal.querySelectorAll('.nearby-row').forEach(function(row) {
            row.addEventListener('click', function() {
                var lat = parseFloat(row.dataset.lat);
                var lng = parseFloat(row.dataset.lng);
                EventBus.emit('command:flyTo', { lat: lat, lng: lng, height: 50000 });
            });
        });
        return;
    }

    // Create modal (first time only)
    _nearbyModal = document.createElement('div');
    _nearbyModal.className = 'nearby-modal';
    _nearbyModal.innerHTML =
        '<div class="nearby-modal-header">'
            + '<span class="nearby-modal-title">NEARBY VESSELS'
            + (hasMlMatches ? ' <span style="font-size:0.625rem;color:var(--accent);font-weight:400;">AI</span>' : '')
            + '</span>'
            + '<span class="nearby-modal-count">' + nearbyVessels.length + '</span>'
            + '<button class="nearby-modal-close">&times;</button>'
        + '</div>'
        + '<div class="nearby-modal-body">' + rowsHtml + '</div>';

    document.body.appendChild(_nearbyModal);

    // Close button
    _nearbyModal.querySelector('.nearby-modal-close').addEventListener('click', function() {
        clearProximity();
    });

    // Drag to move
    (function() {
        var header = _nearbyModal.querySelector('.nearby-modal-header');
        var modal = _nearbyModal;
        var dragging = false, startX, startY, origX, origY;

        header.addEventListener('mousedown', function(e) {
            if (e.target.closest('.nearby-modal-close')) return;
            dragging = true;
            startX = e.clientX;
            startY = e.clientY;
            var rect = modal.getBoundingClientRect();
            origX = rect.left;
            origY = rect.top;
            if (!modal.classList.contains('is-dragged')) {
                modal.style.left = origX + 'px';
                modal.style.top = origY + 'px';
                modal.style.bottom = 'auto';
                modal.style.transform = 'none';
                modal.classList.add('is-dragged');
            }
            e.preventDefault();
        });

        document.addEventListener('mousemove', function(e) {
            if (!dragging) return;
            var dx = e.clientX - startX;
            var dy = e.clientY - startY;
            modal.style.left = (origX + dx) + 'px';
            modal.style.top = (origY + dy) + 'px';
        });

        document.addEventListener('mouseup', function() {
            dragging = false;
        });
    })();

    // Row click — fly to vessel
    _nearbyModal.querySelectorAll('.nearby-row').forEach(function(row) {
        row.addEventListener('click', function() {
            var lat = parseFloat(row.dataset.lat);
            var lng = parseFloat(row.dataset.lng);
            EventBus.emit('command:flyTo', { lat: lat, lng: lng, height: 50000 });
        });
    });

    if (currentMapMode === '2d') {
        setTimeout(function() { syncProximityToLeaflet(); }, 50);
    }
}
window.renderNearbyPanel = renderNearbyPanel;

function closeNearbyModal() {
    if (_nearbyModal && _nearbyModal.parentNode) {
        _nearbyModal.parentNode.removeChild(_nearbyModal);
        _nearbyModal = null;
    }
}
window.closeNearbyModal = closeNearbyModal;

function clearProximity() {
    selectedProximityMmsi = null;
    collisionTargetMmsi = null;
    proximityMissCount = 0;

    // Close nearby modal
    if (_nearbyModal && _nearbyModal.parentNode) {
        _nearbyModal.parentNode.removeChild(_nearbyModal);
        _nearbyModal = null;
    }

    // 자동 추적 + 충돌 페어 초기화
    _collisionTrackingActive = false;
    EventBus.emit('proximity:cleared');

    // Primitive Collections 클리어
    if (proximityLines) proximityLines.removeAll();
    if (proximityLabels) proximityLabels.removeAll();
    if (proximityCogLines) proximityCogLines.removeAll();
    if (proximityCpaPoints) proximityCpaPoints.removeAll();
    if (proximityCpaLabels) proximityCpaLabels.removeAll();
    proximityMap = {};

    // 기존 DataSource도 클리어 (히스토리 모드 호환)
    if (proximityDataSource) proximityDataSource.entities.removeAll();

    if (currentMapMode === '2d' && leafletMap) {
        Object.values(leafletCollisionLines).forEach(function(l) { leafletMap.removeLayer(l); });
        leafletCollisionLines = {};
    }
    var section = document.getElementById('nearbyVesselsSection');
    if (section) section.style.display = 'none';
}
window.clearProximity = clearProximity;

var _proximityRunning = false;
async function updateProximity() {
    if (!selectedProximityMmsi || timeMode !== 'live') {
        clearProximity();
        return;
    }
    if (!latestWsShipsMmsis.has(selectedProximityMmsi)) {
        proximityMissCount++;
        if (proximityMissCount >= 2) {
            clearProximity();
        }
        return;
    }
    proximityMissCount = 0;
    if (_proximityRunning) return;
    _proximityRunning = true;
    try {
        var mmsi = selectedProximityMmsi;

        // 1단계: 후보를 즉시 렌더링 (land-check 없이)
        var candidates = findNearbyVesselsCandidates(mmsi, PROXIMITY_RADIUS_NM, PROXIMITY_MAX_COUNT);
        if (!candidates.selected || candidates.results.length === 0) {
            renderProximityLines(mmsi, []);
            renderNearbyPanel([]);
            return;
        }
        enrichNearbyWithMlRisk(mmsi, candidates.results);
        renderProximityLines(mmsi, candidates.results);
        renderNearbyPanel(candidates.results);

        // 2단계: land-check 비동기 후처리 (육지 차단 쌍 제거)
        var nearby = await findNearbyVessels(mmsi, PROXIMITY_RADIUS_NM, PROXIMITY_MAX_COUNT);
        if (mmsi !== selectedProximityMmsi) return;
        enrichNearbyWithMlRisk(mmsi, nearby);
        renderProximityLines(mmsi, nearby);
        renderNearbyPanel(nearby);
    } finally {
        _proximityRunning = false;
    }
}
window.updateProximity = updateProximity;

/**
 * 충돌 쌍이 백엔드 collision 데이터에서 사라졌는지 확인.
 * fetchCollisionRisks() 후 호출 — 10초마다.
 */
var _collisionTrackingActive = false;
window._collisionTrackingActive = _collisionTrackingActive;

function checkCollisionResolution() {
    if (!_collisionTrackingActive) return;
    var pairA = typeof _collisionPairMmsiA !== 'undefined' ? _collisionPairMmsiA : null;
    var pairB = collisionTargetMmsi;
    if (!pairA || !pairB) return;

    // 백엔드 collision 데이터에서 해당 쌍이 아직 존재하는지 확인
    var allRisks = [].concat(
        (collisionData.distance && collisionData.distance.risks) || [],
        (collisionData.ml && collisionData.ml.risks) || []
    );
    var stillAtRisk = allRisks.some(function(r) {
        return (r.ship_a.mmsi == pairA && r.ship_b.mmsi == pairB)
            || (r.ship_a.mmsi == pairB && r.ship_b.mmsi == pairA);
    });

    if (!stillAtRisk) {
        var selShip = shipDataMap[pairA] || shipDataMap[String(pairA)];
        var tgtShip = shipDataMap[pairB] || shipDataMap[String(pairB)];
        var nameA = (selShip && selShip.name) || String(pairA);
        var nameB = (tgtShip && tgtShip.name) || String(pairB);
        _showCollisionToast(
            '✓ 충돌 위험 해제',
            nameA + ' ↔ ' + nameB + ' — 더 이상 위험 목록에 없음'
        );
        clearProximity();
    }
}
window.checkCollisionResolution = checkCollisionResolution;

// ── EventBus Subscribers ──

EventBus.on('ship:selected', function(data) {
    if (data.mode === 'pair') {
        // ML tab: show only the specific pair
        selectedProximityMmsi = null;
        collisionTargetMmsi = data.target;
        var distNm = haversineNm(data.latA, data.lngA, data.latB, data.lngB);
        var selFallback = { lat: data.latA, lng: data.lngA, sog: data.sogA || 0, cog: data.cogA || 0, name: data.nameA || '' };
        renderProximityLines(data.mmsi, [{
            mmsi: data.target,
            lat: data.latB,
            lng: data.lngB,
            distance: distNm,
            mlRiskLevel: data.riskLevel,
            _selData: selFallback
        }]);
        renderNearbyPanel([]);
    } else if (data.mode === 'proximity') {
        // Distance tab: show all nearby
        collisionTargetMmsi = data.target;
        selectedProximityMmsi = data.mmsi;
        proximityMissCount = 0;
        updateProximity();
    }
});
