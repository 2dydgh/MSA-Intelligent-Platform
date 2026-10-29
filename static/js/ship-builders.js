// ── Shared procedural ship model builders ──
// 횡요 시뮬레이터(roll-viewer)와 선박 상세 미리보기(ship-preview-3d)가 같은 배를 쓰는 유일한 빌더
var ShipBuilders = (function () {
    'use strict';

    var _shipMatCache = {};
    var _envMap = null;
    var _shipName = null;       // set per build() for hull name decals
    var _currentGroup = null;   // 지금 만들고 있는 선박 그룹 — addToShip 이 여기에 붙인다
    var _shipInfo = null;       // 선체 이름·흘수 표시용 AIS 정보(없으면 이름만)

    // 재질은 환경맵을 품는다 — 횡요 화면과 상세 미리보기의 환경맵이 달라 바꿀 때마다 재질 캐시를 비운다
    function setEnvMap(envMap) {
        _envMap = envMap;
        _shipMatCache = {};
        _containerMatCache = {};
    }

    // 선종별 GLB — credits.json 에 파일·저자·라이선스가 모두 적힌 모델만 쓴다(출처 불명 모델 금지)
    function modelFor(typeKey, credits) {
        var c = credits && credits[typeKey];
        if (!c || !c.file || !c.license || !c.author) return null;
        return { url: 'models/ships/' + c.file, credit: c };
    }

    function shipMat(color, opts) {
        // Cache key from all material params
        var r = (opts && opts.roughness !== undefined) ? opts.roughness : 0.55;
        var m = (opts && opts.metalness !== undefined) ? opts.metalness : 0.35;
        var e = (opts && opts.emissive) ? opts.emissive : '';
        var ei = (opts && opts.emissiveIntensity) ? opts.emissiveIntensity : 0;
        var emi = (opts && opts.envMapIntensity !== undefined) ? opts.envMapIntensity : 0.4;
        var key = color + '|' + r + '|' + m + '|' + e + '|' + ei + '|' + emi;
        if (_shipMatCache[key]) return _shipMatCache[key];

        var THREE = window.THREE;
        var params = {
            color: new THREE.Color(color),
            roughness: r,
            metalness: m
        };
        if (_envMap) {
            params.envMap = _envMap;
            params.envMapIntensity = emi;
        }
        if (e) {
            params.emissive = new THREE.Color(e);
            params.emissiveIntensity = ei || 0.8;
        }
        var mat = new THREE.MeshStandardMaterial(params);
        _shipMatCache[key] = mat;
        return mat;
    }

    function addToShip(mesh) {
        _currentGroup.add(mesh);
        return mesh;
    }

    // ── Procedural rust/weathering canvas texture ──
    var _rustTextureCache = {};
    function createRustTexture(baseColor, intensity) {
        var key = baseColor + '|' + intensity;
        if (_rustTextureCache[key]) return _rustTextureCache[key];

        var THREE = window.THREE;
        var sz = 256;
        var canvas = document.createElement('canvas');
        canvas.width = sz; canvas.height = sz;
        var ctx = canvas.getContext('2d');

        // Base hull color
        ctx.fillStyle = baseColor;
        ctx.fillRect(0, 0, sz, sz);

        // Hull plating seams — horizontal weld lines with staggered vertical joints
        ctx.fillStyle = '#000000';
        for (var py = 28; py < sz; py += 44) {
            ctx.globalAlpha = 0.14;
            ctx.fillRect(0, py, sz, 1.5);
            ctx.globalAlpha = 0.06;
            var stagger = ((py / 44) % 2) * 32;
            for (var px = stagger; px < sz; px += 64) {
                ctx.fillRect(px, py - 44, 1.5, 44);
            }
        }
        ctx.globalAlpha = 1.0;

        var rustColors = ['#8B4513', '#A0522D', '#6B3410', '#CD853F', '#D2691E'];

        // Rust patches (elliptical blotches)
        var patchCount = Math.floor(25 * intensity);
        for (var i = 0; i < patchCount; i++) {
            var rx = Math.random() * sz;
            var ry = Math.random() * sz;
            var rw = 4 + Math.random() * 18;
            var rh = 8 + Math.random() * 35;
            ctx.globalAlpha = 0.08 + Math.random() * 0.25 * intensity;
            ctx.fillStyle = rustColors[Math.floor(Math.random() * rustColors.length)];
            ctx.beginPath();
            ctx.ellipse(rx, ry, rw, rh, Math.random() * Math.PI, 0, Math.PI * 2);
            ctx.fill();
        }

        // Vertical rust streaks (water runoff drips)
        var streakCount = Math.floor(6 * intensity);
        for (var s = 0; s < streakCount; s++) {
            var sx = Math.random() * sz;
            var sy = Math.random() * sz * 0.5;
            var sw = 1.5 + Math.random() * 3;
            var sh = 25 + Math.random() * 70;
            ctx.globalAlpha = 0.12 + Math.random() * 0.18 * intensity;
            ctx.fillStyle = rustColors[Math.floor(Math.random() * rustColors.length)];
            ctx.fillRect(sx, sy, sw, sh);
        }

        // Fine grime/dirt speckle
        for (var d = 0; d < 150; d++) {
            ctx.globalAlpha = Math.random() * 0.04 * intensity;
            ctx.fillStyle = Math.random() > 0.5 ? '#2a2a2a' : '#4a3a2a';
            ctx.fillRect(Math.random() * sz, Math.random() * sz, 1 + Math.random() * 2, 1 + Math.random() * 2);
        }
        ctx.globalAlpha = 1.0;

        var texture = new THREE.CanvasTexture(canvas);
        texture.wrapS = THREE.RepeatWrapping;
        texture.wrapT = THREE.RepeatWrapping;
        _rustTextureCache[key] = texture;
        return texture;
    }

    // Rust intensity per ship type
    var RUST_INTENSITY = {
        cargo: 0.6, tanker: 0.5, passenger: 0.15,
        fishing: 0.8, military: 0.12, tug: 0.7, other: 0.4
    };

    // ── 3색 선체 칠 (v: 0 = 갑판연 → 1 = 용골, 높이 기준이라 띠가 수평) ──
    // 외판(선체색) · 흘수선 검은 띠(boot-top) · 선저 방오도료 빨강 + 강판 이음새·웨더링.
    // wlV = 갑판연에서 흘수선까지 / 선체 깊이. 흔들려도 띠가 보이게 흘수선을 걸쳐 칠한다.
    var ANTIFOUL = '#6e2a24';
    var _hullPaintCache = {};
    function createHullPaintTexture(baseColor, type, intensity, wlV) {
        var key = baseColor + '|' + type + '|' + wlV;
        if (_hullPaintCache[key]) return _hullPaintCache[key];
        var THREE = window.THREE;
        var W = 256, H = 256;
        var cv = document.createElement('canvas');
        cv.width = W; cv.height = H;
        var ctx = cv.getContext('2d');

        var bootTop = Math.floor((wlV - 0.05) * H);
        var bootBot = Math.floor((wlV + 0.02) * H);

        // 3-tone bands
        ctx.fillStyle = baseColor;   ctx.fillRect(0, 0, W, bootTop);                 // topside
        ctx.fillStyle = '#15181c';   ctx.fillRect(0, bootTop, W, bootBot - bootTop); // boot-topping
        ctx.fillStyle = ANTIFOUL;    ctx.fillRect(0, bootBot, W, H - bootBot);       // anti-fouling

        // Plating seams — horizontal weld lines + staggered vertical butt joints
        ctx.fillStyle = '#000000';
        for (var py = 20; py < H; py += 30) {
            ctx.globalAlpha = 0.12; ctx.fillRect(0, py, W, 1);
            ctx.globalAlpha = 0.05;
            var stag = ((py / 30) % 2) * 42;
            for (var px = stag; px < W; px += 84) ctx.fillRect(px, py - 30, 1, 30);
        }
        ctx.globalAlpha = 1;

        // Weathering — streaks run down from deck & boot-topping (topside only)
        var rust = ['#8B4513', '#A0522D', '#6B3410', '#CD853F'];
        var streaks = Math.floor(14 * intensity);
        for (var s = 0; s < streaks; s++) {
            var startBoot = Math.random() < 0.5;
            var sy = startBoot ? bootTop : Math.random() * bootTop * 0.4;
            ctx.globalAlpha = 0.10 + Math.random() * 0.16 * intensity;
            ctx.fillStyle = rust[Math.floor(Math.random() * rust.length)];
            ctx.fillRect(Math.random() * W, sy, 1 + Math.random() * 2.5, 12 + Math.random() * 46);
        }
        var patches = Math.floor(10 * intensity);
        for (var i = 0; i < patches; i++) {
            ctx.globalAlpha = 0.06 + Math.random() * 0.14 * intensity;
            ctx.fillStyle = rust[Math.floor(Math.random() * rust.length)];
            ctx.beginPath();
            ctx.ellipse(Math.random() * W, Math.random() * bootTop, 3 + Math.random() * 10, 5 + Math.random() * 16, Math.random() * Math.PI, 0, Math.PI * 2);
            ctx.fill();
        }
        for (var d = 0; d < 120; d++) {
            ctx.globalAlpha = Math.random() * 0.04 * intensity;
            ctx.fillStyle = Math.random() > 0.5 ? '#2a2a2a' : '#4a3a2a';
            ctx.fillRect(Math.random() * W, Math.random() * H, 1 + Math.random() * 2, 1 + Math.random() * 2);
        }
        ctx.globalAlpha = 1;

        var tex = new THREE.CanvasTexture(cv);
        tex.flipY = false;                       // 캔버스 위쪽 = v 0 = 갑판연 (기본값이면 띠가 뒤집힌다)
        tex.wrapS = THREE.RepeatWrapping;        // tile plating along hull length
        tex.wrapT = THREE.ClampToEdgeWrapping;   // 3-tone bands map once over height
        tex.repeat.set(3, 1);
        tex.anisotropy = 4;
        _hullPaintCache[key] = tex;
        return tex;
    }

    // Grayscale bump — weld seams as shallow grooves so steel reads in relief, not flat paint.
    var _hullBumpTex = null;
    function createHullBumpTexture() {
        if (_hullBumpTex) return _hullBumpTex;
        var THREE = window.THREE;
        var W = 256, H = 256;
        var cv = document.createElement('canvas');
        cv.width = W; cv.height = H;
        var ctx = cv.getContext('2d');
        ctx.fillStyle = '#808080'; ctx.fillRect(0, 0, W, H);
        for (var py = 20; py < H; py += 30) {
            ctx.fillStyle = '#4a4a4a'; ctx.fillRect(0, py, W, 1);       // groove
            ctx.fillStyle = '#a8a8a8'; ctx.fillRect(0, py + 1, W, 1);   // bead
            var stag = ((py / 30) % 2) * 42;
            ctx.fillStyle = '#5a5a5a';
            for (var px = stag; px < W; px += 84) ctx.fillRect(px, py - 30, 1, 30);
        }
        for (var d = 0; d < 400; d++) {
            ctx.globalAlpha = Math.random() * 0.08;
            ctx.fillStyle = Math.random() > 0.5 ? '#000000' : '#ffffff';
            ctx.fillRect(Math.random() * W, Math.random() * H, 2, 2);
        }
        ctx.globalAlpha = 1;
        var tex = new THREE.CanvasTexture(cv);
        tex.flipY = false;
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        tex.repeat.set(3, 1);
        _hullBumpTex = tex;
        return tex;
    }

    function rustHullMat(baseColor, type, wlV) {
        var THREE = window.THREE;
        var intensity = RUST_INTENSITY[type] || 0.4;
        var params = {
            map: createHullPaintTexture(baseColor, type, intensity, wlV),
            bumpMap: createHullBumpTexture(),
            bumpScale: 0.04,
            roughness: 0.6,
            metalness: 0.12,   // 도장한 강판 — 금속보다 페인트에 가깝다
            side: THREE.DoubleSide
        };
        if (_envMap) {
            params.envMap = _envMap;
            params.envMapIntensity = 0.4;
        }
        return new THREE.MeshStandardMaterial(params);
    }

    // ── Corrugated container texture — vertical ribs + grime so boxes read as
    // real containers instead of flat-shaded toy blocks ──
    var _containerTexCache = {};
    function createContainerTexture(baseColor) {
        if (_containerTexCache[baseColor]) return _containerTexCache[baseColor];
        var THREE = window.THREE;
        var w = 128, h = 128;
        var cv = document.createElement('canvas');
        cv.width = w; cv.height = h;
        var ctx = cv.getContext('2d');
        ctx.fillStyle = baseColor;
        ctx.fillRect(0, 0, w, h);

        // Vertical corrugation ribs (shadow + highlight pair)
        for (var x = 0; x < w; x += 8) {
            ctx.globalAlpha = 0.22;
            ctx.fillStyle = '#000000';
            ctx.fillRect(x, 0, 2, h);
            ctx.globalAlpha = 0.13;
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(x + 4, 0, 2, h);
        }

        // Grime streaks running down from the roof line
        ctx.fillStyle = '#1a1a1a';
        for (var s = 0; s < 5; s++) {
            ctx.globalAlpha = 0.05 + Math.random() * 0.1;
            ctx.fillRect(Math.random() * w, 0, 2 + Math.random() * 4, 20 + Math.random() * 60);
        }

        // Corner-casting frame
        ctx.globalAlpha = 0.35;
        ctx.strokeStyle = '#000000';
        ctx.lineWidth = 6;
        ctx.strokeRect(0, 0, w, h);
        ctx.globalAlpha = 1;

        var tex = new THREE.CanvasTexture(cv);
        _containerTexCache[baseColor] = tex;
        return tex;
    }

    // Per-face materials: corrugated sides, plain darker roof/floor.
    // BoxGeometry face order: +x, -x, +y(top), -y, +z, -z
    var _containerMatCache = {};
    function containerMats(baseColor) {
        if (_containerMatCache[baseColor]) return _containerMatCache[baseColor];
        var THREE = window.THREE;
        var side = new THREE.MeshStandardMaterial({
            map: createContainerTexture(baseColor),
            roughness: 0.85,
            metalness: 0.15
        });
        var top = new THREE.MeshStandardMaterial({
            color: new THREE.Color(baseColor).multiplyScalar(0.7),
            roughness: 0.9,
            metalness: 0.15
        });
        if (_envMap) {
            side.envMap = _envMap; side.envMapIntensity = 0.2;
            top.envMap = _envMap; top.envMapIntensity = 0.15;
        }
        var mats = [side, side, top, top, side, side];
        _containerMatCache[baseColor] = mats;
        return mats;
    }


    // ── Hull identity decals — painted ship name (bow quarters + stern) and
    // draft marks, rendered as thin planes floating just off the hull plating ──
    var HULL_DIMS = {
        cargo:     { length: 17, beam: 3.8, deckY: 3.0, wlY: 1.6 },
        tanker:    { length: 18, beam: 4.4, deckY: 3.0, wlY: 1.6 },
        passenger: { length: 18, beam: 5.0, deckY: 3.4, wlY: 1.4 },
        fishing:   { length: 10, beam: 2.8, deckY: 2.5, wlY: 1.4 },
        military:  { length: 18, beam: 3.2, deckY: 2.9, wlY: 1.6 },
        tug:       { length: 8,  beam: 3.6, deckY: 3.0, wlY: 1.6 },
        other:     { length: 11, beam: 3.2, deckY: 2.8, wlY: 1.5 }
    };

    function makeTextTexture(text, color, w, h) {
        var THREE = window.THREE;
        var cv = document.createElement('canvas');
        cv.width = w; cv.height = h;
        var ctx = cv.getContext('2d');
        var fs = Math.min(h * 0.68, (w * 0.92) / Math.max(text.length, 1) * 1.7);
        ctx.font = '700 ' + fs.toFixed(0) + "px 'Rajdhani', 'S-CoreDream-6Bold', 'Pretendard Variable', sans-serif";
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = color;
        ctx.globalAlpha = 0.92;
        ctx.fillText(text, w / 2, h / 2);
        return new THREE.CanvasTexture(cv);
    }

    // Draft mark column: depth numbers + gauge ticks, read bottom-up like real marks
    function makeDraftTexture(color) {
        var THREE = window.THREE;
        var cv = document.createElement('canvas');
        cv.width = 96; cv.height = 256;
        var ctx = cv.getContext('2d');
        ctx.font = "700 38px 'JetBrains Mono', 'Pretendard Variable', monospace";
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = color;
        ctx.globalAlpha = 0.85;
        var levels = [8, 6, 4, 2];
        for (var i = 0; i < levels.length; i++) {
            var y = 32 + i * 64;
            ctx.fillText(String(levels[i]) + 'M', 6, y);
            ctx.fillRect(64, y - 3, 26, 6);
        }
        return new THREE.CanvasTexture(cv);
    }

    var hullMeshRef = null;   // set by each builder; decals project onto this mesh
    var _decalProxy = null;   // non-indexed copy — r137 DecalGeometry rejects indexed geometry

    function _getDecalProxy() {
        var THREE = window.THREE;
        if (_decalProxy && _decalProxy.userData.src === hullMeshRef) return _decalProxy;
        var geo = hullMeshRef.geometry.index
            ? hullMeshRef.geometry.toNonIndexed()
            : hullMeshRef.geometry;
        _decalProxy = new THREE.Mesh(geo, hullMeshRef.material);
        _decalProxy.position.copy(hullMeshRef.position);
        _decalProxy.rotation.copy(hullMeshRef.rotation);
        _decalProxy.scale.copy(hullMeshRef.scale);
        _decalProxy.updateMatrixWorld(true);
        _decalProxy.userData.src = hullMeshRef;
        return _decalProxy;
    }

    // Project a texture onto the hull plating so it hugs the curvature like paint.
    // Falls back to a floating plane when DecalGeometry isn't loaded.
    function _projectHullDecal(tex, pos, rotY, w, h) {
        var THREE = window.THREE;
        if (THREE.DecalGeometry && hullMeshRef && _currentGroup) {
            var geo = new THREE.DecalGeometry(
                _getDecalProxy(),
                new THREE.Vector3(pos.x, pos.y, pos.z),
                new THREE.Euler(0, rotY, 0),
                new THREE.Vector3(w, h, 2.0)
            );
            var mat = new THREE.MeshStandardMaterial({
                map: tex,
                transparent: true,
                depthWrite: false,
                polygonOffset: true,
                polygonOffsetFactor: -4,
                roughness: 0.7,
                metalness: 0.1,
                // Hull triangles have mixed winding (masked by the hull's own
                // DoubleSide material) — without this the decal gets culled.
                side: THREE.DoubleSide
            });
            addToShip(new THREE.Mesh(geo, mat)).userData.decal = true;
            return;
        }
        var plane = new THREE.Mesh(new THREE.PlaneGeometry(w, h), _decalMat(tex));
        plane.rotation.y = rotY;
        plane.position.set(pos.x, pos.y, pos.z);
        plane.userData.decal = true;   // 예측 고스트는 글씨를 숨긴다
        addToShip(plane);
    }

    function _decalMat(tex) {
        var THREE = window.THREE;
        return new THREE.MeshStandardMaterial({
            map: tex,
            transparent: true,
            roughness: 0.7,
            metalness: 0.1,
            polygonOffset: true,
            polygonOffsetFactor: -2
        });
    }

    function addHullIdentity(THREE, type) {
        var dims = HULL_DIMS[type] || HULL_DIMS.other;
        var ship = _shipInfo;
        var name = (ship && ship.name && ship.name !== 'UNKNOWN') ? String(ship.name).toUpperCase() : null;
        // Light text on dark hulls, dark text on the pale passenger/military hulls
        var textColor = (type === 'passenger' || type === 'military') ? '#23303c' : '#e8edf2';
        var nameY = dims.wlY + (dims.deckY - dims.wlY) * 0.58;
        var halfZ = dims.beam / 2 + 0.06;

        if (name) {
            var nameW = Math.min(dims.length * 0.22, 0.42 * name.length + 0.8);
            var nameH = nameW * 0.26;
            var tex = makeTextTexture(name, textColor, 512, 96);
            _projectHullDecal(tex, { x: dims.length * 0.22, y: nameY, z: halfZ }, 0, nameW, nameH);
            _projectHullDecal(tex, { x: dims.length * 0.22, y: nameY, z: -halfZ }, Math.PI, nameW, nameH);
            _projectHullDecal(tex, { x: -dims.length / 2 - 0.02, y: nameY, z: 0 }, -Math.PI / 2, nameW * 0.75, nameH * 0.75);
        }

        // Draft marks — big merchant/naval hulls only. Midship, where the hull is
        // full-beam (the bow taper slips out of the decal projection box).
        if (type === 'cargo' || type === 'tanker' || type === 'passenger' || type === 'military') {
            var dTex = makeDraftTexture(textColor);
            _projectHullDecal(dTex, { x: 0, y: dims.wlY + 0.2, z: halfZ }, 0, 0.5, 1.4);
            _projectHullDecal(dTex, { x: 0, y: dims.wlY + 0.2, z: -halfZ }, Math.PI, 0.5, 1.4);
        }
    }

    // ── Underwater & stern fittings ──
    function addPropeller(THREE, x, y, r, z) {
        var prop = new THREE.Group();
        var bronze = shipMat('#9c7a45', { metalness: 0.8, roughness: 0.35 });
        var hubGeo = new THREE.CylinderGeometry(0.12 * r, 0.16 * r, 0.38 * r, 8);
        hubGeo.rotateZ(Math.PI / 2);
        prop.add(new THREE.Mesh(hubGeo, bronze));
        for (var i = 0; i < 4; i++) {
            var pivot = new THREE.Group();
            var bladeGeo = new THREE.BoxGeometry(0.05 * r, 0.85 * r, 0.3 * r);
            var blade = new THREE.Mesh(bladeGeo, bronze);
            blade.position.y = 0.5 * r;
            blade.rotation.y = 0.45; // blade pitch
            pivot.add(blade);
            pivot.rotation.x = i * Math.PI / 2 + 0.4;
            prop.add(pivot);
        }
        prop.position.set(x, y, z || 0);
        addToShip(prop);
    }

    // ── 갑판 난간 — 기둥 + 위·중간 난간. 가늘어지는 선수·선미에서도 기둥이 현 안쪽에 선다 ──
    function addDeckRailing(THREE, opts) {
        var count = opts.postCount || 7;
        var height = opts.postHeight || 0.8;
        var y = opts.y, side = opts.z < 0 ? -1 : 1;
        var mat = shipMat(opts.color || '#a1a1aa', { metalness: 0.4, roughness: 0.6 });
        var postGeo = new THREE.CylinderGeometry(0.02, 0.025, height, 4);
        var pts = [];
        for (var i = 0; i <= count; i++) {
            var x = opts.startX + (opts.endX - opts.startX) * i / count;
            var z = side * Math.max(0, Math.min(Math.abs(opts.z), hullHalfBeamAt(x) - 0.05));
            pts.push(new THREE.Vector3(x, y, z));
            addToShip(new THREE.Mesh(postGeo, mat)).position.set(x, y + height / 2, z);
        }
        var up = new THREE.Vector3(0, 1, 0);
        [1, 0.5].forEach(function (k) {
            for (var j = 0; j < count; j++) {
                var p0 = pts[j], p1 = pts[j + 1];
                var bar = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, p0.distanceTo(p1), 4), mat);
                bar.position.set((p0.x + p1.x) / 2, y + height * k, (p0.z + p1.z) / 2);
                bar.quaternion.setFromUnitVectors(up, p1.clone().sub(p0).normalize());
                addToShip(bar);
            }
        });
    }

    // ── Ship detail helpers ──

    // 구상선수 — 흘수선 아래 선수재 앞으로 살짝 나온 물방울. 선체 칠과 같은 방오도료.
    function addBulbousBow(THREE, x, y, radius) {
        var geo = new THREE.SphereGeometry(radius, 16, 10);
        geo.scale(2.2, 0.7, 0.5);
        addToShip(new THREE.Mesh(geo, shipMat(ANTIFOUL, { roughness: 0.6, metalness: 0.12 }))).position.set(x, y, 0);
    }



    // Rudder blade + stock
    function addRudder(THREE, sternX, y, height) {
        var bladeGeo = new THREE.BoxGeometry(0.5, height, 0.06);
        addToShip(new THREE.Mesh(bladeGeo, shipMat(ANTIFOUL, { roughness: 0.7 }))).position.set(sternX, y, 0);   // 물속 — 선저 칠
        var stockGeo = new THREE.CylinderGeometry(0.04, 0.04, height * 0.6, 6);
        addToShip(new THREE.Mesh(stockGeo, shipMat('#4b5563', { metalness: 0.5 }))).position.set(sternX + 0.1, y + height * 0.5, 0);
    }


    // 선체 평면형 폭 비율(0..1): 선미 → 평행부 → 선수. t = 선미 0 → 선수 1
    function widthFactor(t, bowFine, sternFull) {
        var wf;
        if (t < 0.3) wf = sternFull + (1 - sternFull) * Math.pow(t / 0.3, 0.8);
        else if (t < 0.55) wf = 1.0;
        else wf = Math.pow(Math.max(1 - (t - 0.55) / 0.45, 0), bowFine);
        return Math.max(wf, 0.015);
    }

    var _hullPlan = null;   // 지금 만드는 선체의 평면형 — 난간을 선체 폭 안에 세운다
    function hullHalfBeamAt(x) {
        var h = _hullPlan;
        if (!h) return Infinity;
        var t = (x + h.L * 0.45) / h.L;
        if (t < 0 || t > 1) return 0;
        return h.B / 2 * widthFactor(t, h.bowFine, h.sternFull);
    }

    // ── createHullGeometry() — 곡면 선체 ──
    // 선수: 용골까지 꽉 찬 선수재가 위로 갈수록 앞으로 기울고(레이크) 벌어지며(플레어) 현호로 올라간다.
    // 선미: 용골이 흘수선 바로 위 트랜섬까지 올라온다. 재질 그룹 0 = 외판, 1 = 갑판(선체 평면형 그대로).
    function createHullGeometry(THREE, opts) {
        var L = opts.length, B = opts.beam, D = opts.depth;
        var bowFine = opts.bowFineness || 1.5;
        var sternFull = opts.sternFullness || 0.7;
        var transom = (opts.wlFrac || 0.5) * 0.92;   // 트랜섬 아랫단 = 흘수선 바로 위
        var rake = L * 0.035, sheer = D * 0.12;

        // Cross-section profile: starboard deck edge → keel
        // [z_frac (1=halfBeam), y_frac (1=depth)]
        var hp = [
            [1.00, 0.00], [1.02, 0.08], [1.00, 0.25],
            [0.94, 0.42], [0.80, 0.60], [0.55, 0.78],
            [0.25, 0.92], [0.00, 1.00]
        ];
        if (opts.bulwark) hp.unshift([1.00, -opts.bulwark / D]);   // 현장(갑판 위로 올라온 외판)
        var d0 = opts.bulwark ? 1 : 0;                               // 갑판연 고리 번호
        // Full ring: starboard → keel → port
        var ring = [];
        for (var i = 0; i < hp.length; i++) ring.push(hp[i]);
        for (var i = hp.length - 2; i >= 0; i--) ring.push([-hp[i][0], hp[i][1]]);
        var NR = ring.length;
        var NS = 20;
        var sternX = -(L * 0.45), bowX = L * 0.55;
        var positions = [];
        var uvs = [];   // u = station along length(0..1), v = 갑판연 아래 깊이 / D (높이 기준 → 칠 띠가 수평)

        function stationDepth(t) {
            if (t < 0.15) return D * (transom + (1 - transom) * Math.pow(t / 0.15, 0.7));   // 선미 런
            if (t > 0.92) return D * (1 - 0.35 * Math.pow((t - 0.92) / 0.08, 2));         // 둥근 선수 발치
            return D;
        }

        for (var s = 0; s <= NS; s++) {
            var t = s / NS;
            var x0 = sternX + t * (bowX - sternX);
            var halfB = B / 2 * widthFactor(t, bowFine, sternFull);
            var localD = stationDepth(t);
            var bow = Math.max(0, (t - 0.8) / 0.2);
            for (var r = 0; r < NR; r++) {
                var up = 1 - ring[r][1];   // 갑판연 1 → 용골 0
                var y = -ring[r][1] * localD + sheer * up * bow * bow;
                positions.push(x0 + rake * up * bow * bow, y, ring[r][0] * halfB);
                uvs.push(t, -y / D);
            }
        }
        var side = [], deck = [];
        for (var s = 0; s < NS; s++) {
            for (var r = 0; r < NR - 1; r++) {
                var a = s * NR + r, b = a + 1;
                var c = (s + 1) * NR + r, d = c + 1;
                side.push(a, c, b);
                side.push(b, c, d);
            }
            // 갑판 — 좌우 갑판연을 잇는다. 상자 갑판과 달리 가늘어지는 선수·선미 밖으로 안 나간다.
            var da = s * NR + d0, db = s * NR + (NR - 1 - d0);
            var dc = (s + 1) * NR + d0, dd = (s + 1) * NR + (NR - 1 - d0);
            deck.push(da, dc, db);
            deck.push(db, dc, dd);
        }
        // 트랜섬 면
        var sci = positions.length / 3;
        positions.push(sternX, -transom * D * 0.5, 0);
        uvs.push(0, transom * 0.5);
        for (var r = 0; r < NR - 1; r++) side.push(r + 1, r, sci);
        deck.push(d0, NR - 1 - d0, sci);

        // Bow cap — the forward ring collapses to a thin slit; fan it to a bow-tip centre
        var bowBase = NS * NR;
        var bci = positions.length / 3;
        var bowD = stationDepth(1);
        positions.push(bowX + rake * 0.5, -bowD * 0.5 + sheer * 0.5, 0);
        uvs.push(1, bowD * 0.5 / D);
        for (var br = 0; br < NR - 1; br++) side.push(bowBase + br, bowBase + br + 1, bci);
        side.push(bowBase + (NR - 1), bowBase + 0, bci);

        var geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
        geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
        geo.setIndex(side.concat(deck));
        geo.addGroup(0, side.length, 0);
        geo.addGroup(side.length, deck.length, 1);
        geo.computeVertexNormals();
        return geo;
    }

    // 선체(외판 + 갑판)를 만들어 붙인다 — 흘수선은 HULL_DIMS[type].wlY(배 좌표)
    function addHull(THREE, type, color, deckColor, opts, y) {
        var wlY = (HULL_DIMS[type] || HULL_DIMS.other).wlY;
        opts.wlFrac = (y - wlY) / opts.depth;
        _hullPlan = { L: opts.length, B: opts.beam, bowFine: opts.bowFineness || 1.5, sternFull: opts.sternFullness || 0.7 };
        var hull = new THREE.Mesh(createHullGeometry(THREE, opts), [
            rustHullMat(color, type, opts.wlFrac),
            shipMat(deckColor, { roughness: 0.85, metalness: 0.15 })
        ]);
        hull.position.set(0, y, 0);
        hullMeshRef = hull;
        addToShip(hull);
        return hull;
    }

    // ── buildSpray() — bow spray particle system ──
    // ── buildSpray() — sea mist / fog particle system ──
    // ── buildSpray() — 선수 포말 입자(정상 bow wave + 슬램 스프레이). sprayPoints는 매 프레임
    //    shipWorldPos에 부착되고 좌표는 선체-로컬. 입자는 뱃머리에서 솟구쳐 중력으로 떨어진다. ──

    function buildTanker(THREE, color) {
        addHull(THREE, 'tanker', '#5d3328', '#46594c', {
            length: 18, beam: 4.4, depth: 3.0,
            bowFineness: 1.0, sternFullness: 0.8
        }, 3.0);

        // Tank dome tops (spherical caps)
        for (var td = -2; td <= 2; td++) {
            var domeGeo = new THREE.SphereGeometry(1.4, 12, 6, 0, Math.PI * 2, 0, Math.PI / 3);
            addToShip(new THREE.Mesh(domeGeo, shipMat('#c9ced3', { roughness: 0.7, metalness: 0.3 }))).position.set(td * 3, 3.1, 0);
        }

        // Catwalk (elevated walkway along centerline)
        var catwalkGeo = new THREE.BoxGeometry(14, 0.06, 0.4);
        addToShip(new THREE.Mesh(catwalkGeo, shipMat('#71717a', { metalness: 0.5 }))).position.set(0, 3.8, 0);
        for (var cs = -3; cs <= 3; cs++) {
            var csGeo = new THREE.CylinderGeometry(0.03, 0.03, 0.7, 4);
            addToShip(new THREE.Mesh(csGeo, shipMat('#71717a', { metalness: 0.5 }))).position.set(cs * 2, 3.45, 0);
        }

        // Pipelines (3 parallel)
        for (var p = -1; p <= 1; p++) {
            var pipeGeo = new THREE.CylinderGeometry(0.08, 0.08, 12, 8);
            pipeGeo.rotateZ(Math.PI / 2);
            addToShip(new THREE.Mesh(pipeGeo, shipMat('#71717a', { metalness: 0.6 }))).position.set(0, 3.3, p * 1.2);
        }

        var manifoldGeo = new THREE.CylinderGeometry(0.5, 0.5, 0.4, 12);
        addToShip(new THREE.Mesh(manifoldGeo, shipMat('#52525b', { metalness: 0.7 }))).position.set(0, 3.5, 0);

        for (var r = -1; r <= 1; r++) {
            var riserGeo = new THREE.CylinderGeometry(0.06, 0.06, 0.8, 6);
            addToShip(new THREE.Mesh(riserGeo, shipMat('#71717a', { metalness: 0.6 }))).position.set(0, 3.5, r * 1.2);
        }

        // Vent pipes (PV valves on each tank)
        for (var vp = -2; vp <= 2; vp++) {
            var ventGeo = new THREE.CylinderGeometry(0.05, 0.05, 1.0, 6);
            addToShip(new THREE.Mesh(ventGeo, shipMat('#a1a1aa', { metalness: 0.4 }))).position.set(vp * 3, 4.0, 1.5);
            var capGeo = new THREE.CylinderGeometry(0.12, 0.08, 0.15, 6);
            addToShip(new THREE.Mesh(capGeo, shipMat('#71717a', { metalness: 0.5 }))).position.set(vp * 3, 4.55, 1.5);
        }

        // Bridge (multi-layer) — white accommodation block
        var bridgeGeo = new THREE.BoxGeometry(3.5, 2.0, 3.5);
        addToShip(new THREE.Mesh(bridgeGeo, shipMat('#d6dde3', { roughness: 0.6, metalness: 0.15 }))).position.set(-5.5, 4.0, 0);
        var bridgeUpperGeo = new THREE.BoxGeometry(3.0, 1.0, 3.2);
        addToShip(new THREE.Mesh(bridgeUpperGeo, shipMat('#e3e9ee', { roughness: 0.6, metalness: 0.15 }))).position.set(-5.5, 5.5, 0);

        // Bridge wings
        var wingGeo = new THREE.BoxGeometry(1.0, 0.8, 0.6);
        addToShip(new THREE.Mesh(wingGeo, shipMat('#d6dde3', { roughness: 0.6, metalness: 0.15 }))).position.set(-5.5, 5.4, 2.2);
        addToShip(new THREE.Mesh(wingGeo.clone(), shipMat('#d6dde3', { roughness: 0.6, metalness: 0.15 }))).position.set(-5.5, 5.4, -2.2);

        // Windows (front + sides)
        var winGeo = new THREE.BoxGeometry(0.1, 0.5, 2.8);
        addToShip(new THREE.Mesh(winGeo, shipMat('#38bdf8', { emissive: '#38bdf8', emissiveIntensity: 0.8 }))).position.set(-3.7, 5.5, 0);
        var winSideGeo = new THREE.BoxGeometry(2.5, 0.4, 0.08);
        addToShip(new THREE.Mesh(winSideGeo, shipMat('#38bdf8', { emissive: '#38bdf8', emissiveIntensity: 0.5 }))).position.set(-5.5, 5.5, 1.62);
        addToShip(new THREE.Mesh(winSideGeo.clone(), shipMat('#38bdf8', { emissive: '#38bdf8', emissiveIntensity: 0.5 }))).position.set(-5.5, 5.5, -1.62);

        // Funnel with cap
        var funnelGeo = new THREE.CylinderGeometry(0.4, 0.5, 2.2, 8);
        addToShip(new THREE.Mesh(funnelGeo, shipMat('#27272a'))).position.set(-6.5, 5.5, 0);
        var stripeGeo = new THREE.CylinderGeometry(0.52, 0.52, 0.3, 8);
        addToShip(new THREE.Mesh(stripeGeo, shipMat(color))).position.set(-6.5, 5.8, 0);
        var fCapGeo = new THREE.CylinderGeometry(0.45, 0.38, 0.2, 8);
        addToShip(new THREE.Mesh(fCapGeo, shipMat('#1e1e1e'))).position.set(-6.5, 6.65, 0);

        // Mast with radar
        var mastGeo = new THREE.CylinderGeometry(0.04, 0.06, 3, 6);
        addToShip(new THREE.Mesh(mastGeo, shipMat('#9ca3af', { metalness: 0.5 }))).position.set(-5.5, 7.5, 0);
        var radarGeo = new THREE.BoxGeometry(1.5, 0.06, 0.3);
        addToShip(new THREE.Mesh(radarGeo, shipMat('#94a3b8', { metalness: 0.4 }))).position.set(-5.5, 8.8, 0);

        // Deck railing (port & starboard)
        addDeckRailing(THREE, { startX: -6.6, endX: 7, y: 3.1, z: 2.1, postCount: 7, postHeight: 0.8 });
        addDeckRailing(THREE, { startX: -6.6, endX: 7, y: 3.1, z: -2.1, postCount: 7, postHeight: 0.8 });

        // Bow mooring bollards
        var bowBollardGeo = new THREE.CylinderGeometry(0.1, 0.12, 0.3, 8);
        addToShip(new THREE.Mesh(bowBollardGeo, shipMat('#4b5563', { metalness: 0.6 }))).position.set(7, 3.2, 0.6);
        addToShip(new THREE.Mesh(bowBollardGeo.clone(), shipMat('#4b5563', { metalness: 0.6 }))).position.set(7, 3.2, -0.6);

        // Rudder
        addRudder(THREE, -7.75, 0.8, 1.8);
        // Propeller + bulbous bow (kept deep so it only hints through the water)
        addPropeller(THREE, -7.2, 0.8, 1.0);
        addBulbousBow(THREE, 8.3, 0.7, 0.95);
    }

    // ── Cargo: 컨테이너 적재, 크레인, 높은 브릿지, 래싱브릿지, 레일링 ──
    function buildCargo(THREE, color) {
        addHull(THREE, 'cargo', '#2c3e50', '#3f3f46', {
            length: 17, beam: 3.8, depth: 3.0,
            bowFineness: 1.3, sternFullness: 0.7
        }, 3.0);

        // Hold covers (flat panels between container bays)
        var holdCoverGeo = new THREE.BoxGeometry(1.4, 0.08, 3.4);
        for (var hc = 0; hc < 4; hc++) {
            addToShip(new THREE.Mesh(holdCoverGeo, shipMat('#52525b', { roughness: 0.7 }))).position.set(3.5 - hc * 2, 3.15, 0);
        }

        // Containers with lashing rods (visible gaps between) — weathered
        // shipping-line tones, not saturated web colors
        var containerColors = ['#9b3b2e', '#27506e', '#3a5f47', '#b06a28', '#5b6068', '#6e3f4a'];
        var rows = [
            { x: 3.5, layers: 3 },
            { x: 1.5, layers: 2 },
            { x: -0.5, layers: 3 },
            { x: -2.5, layers: 2 }
        ];

        rows.forEach(function (row) {
            for (var layer = 0; layer < row.layers; layer++) {
                for (var z = -1; z <= 1; z++) {
                    var cGeo = new THREE.BoxGeometry(1.6, 0.9, 1.1);
                    var cColor = containerColors[Math.floor(Math.random() * containerColors.length)];
                    var container = new THREE.Mesh(cGeo, containerMats(cColor));
                    container.position.set(row.x, 3.6 + layer * 0.95, z * 1.2);
                    addToShip(container);
                }
            }
            // Lashing bridge between container stacks
            var lashGeo = new THREE.BoxGeometry(0.15, 0.6, 3.6);
            addToShip(new THREE.Mesh(lashGeo, shipMat('#fbbf24', { metalness: 0.4 }))).position.set(row.x + 0.9, 3.5, 0);
        });

        // Crane pair (A-frame style)
        var craneBaseGeo = new THREE.BoxGeometry(0.3, 3, 0.3);
        addToShip(new THREE.Mesh(craneBaseGeo, shipMat('#fbbf24', { metalness: 0.5 }))).position.set(-4, 4.5, 1.2);
        addToShip(new THREE.Mesh(craneBaseGeo.clone(), shipMat('#fbbf24', { metalness: 0.5 }))).position.set(-4, 4.5, -1.2);
        // Cross beam
        var crossGeo = new THREE.BoxGeometry(0.15, 0.15, 2.4);
        addToShip(new THREE.Mesh(crossGeo, shipMat('#fbbf24', { metalness: 0.5 }))).position.set(-4, 5.8, 0);

        var craneBoomGeo = new THREE.CylinderGeometry(0.08, 0.1, 4, 6);
        craneBoomGeo.rotateZ(Math.PI / 4);
        addToShip(new THREE.Mesh(craneBoomGeo, shipMat('#fbbf24', { metalness: 0.5 }))).position.set(-3, 6.5, 0);
        // Crane cable
        var cableGeo = new THREE.CylinderGeometry(0.015, 0.015, 3, 4);
        addToShip(new THREE.Mesh(cableGeo, shipMat('#71717a'))).position.set(-1.8, 5.8, 0);

        // Bridge (multi-deck) — white accommodation block, like real ships
        var bridgeLowerGeo = new THREE.BoxGeometry(3, 2.5, 3.5);
        addToShip(new THREE.Mesh(bridgeLowerGeo, shipMat('#d6dde3', { roughness: 0.6, metalness: 0.15 }))).position.set(-5.5, 4.3, 0);
        var bridgeUpperGeo = new THREE.BoxGeometry(2.5, 1.2, 3.2);
        addToShip(new THREE.Mesh(bridgeUpperGeo, shipMat('#e3e9ee', { roughness: 0.6, metalness: 0.15 }))).position.set(-5.5, 6.2, 0);

        // Bridge wings
        var bWingGeo = new THREE.BoxGeometry(0.8, 0.6, 0.5);
        addToShip(new THREE.Mesh(bWingGeo, shipMat('#d6dde3', { roughness: 0.6, metalness: 0.15 }))).position.set(-5.5, 6.1, 2.1);
        addToShip(new THREE.Mesh(bWingGeo.clone(), shipMat('#d6dde3', { roughness: 0.6, metalness: 0.15 }))).position.set(-5.5, 6.1, -2.1);

        // Windows (front + sides)
        var winGeo = new THREE.BoxGeometry(0.1, 0.6, 2.8);
        addToShip(new THREE.Mesh(winGeo, shipMat('#38bdf8', { emissive: '#38bdf8', emissiveIntensity: 0.8 }))).position.set(-3.95, 6.2, 0);
        var winSideGeo = new THREE.BoxGeometry(2.0, 0.4, 0.08);
        addToShip(new THREE.Mesh(winSideGeo, shipMat('#38bdf8', { emissive: '#38bdf8', emissiveIntensity: 0.5 }))).position.set(-5.5, 6.2, 1.62);
        addToShip(new THREE.Mesh(winSideGeo.clone(), shipMat('#38bdf8', { emissive: '#38bdf8', emissiveIntensity: 0.5 }))).position.set(-5.5, 6.2, -1.62);

        // Funnel with cap — red body, black cap (classic livery)
        var funnelGeo = new THREE.CylinderGeometry(0.35, 0.45, 2, 8);
        addToShip(new THREE.Mesh(funnelGeo, shipMat('#a63d35', { roughness: 0.6 }))).position.set(-6.5, 6.5, 0);
        var fCapGeo = new THREE.CylinderGeometry(0.4, 0.33, 0.2, 8);
        addToShip(new THREE.Mesh(fCapGeo, shipMat('#1e1e1e'))).position.set(-6.5, 7.55, 0);

        // Mast with radar
        var mastGeo = new THREE.CylinderGeometry(0.04, 0.06, 2.5, 6);
        addToShip(new THREE.Mesh(mastGeo, shipMat('#9ca3af', { metalness: 0.5 }))).position.set(-5.5, 8.0, 0);
        var radarGeo = new THREE.BoxGeometry(1.2, 0.06, 0.25);
        addToShip(new THREE.Mesh(radarGeo, shipMat('#94a3b8', { metalness: 0.4 }))).position.set(-5.5, 9.1, 0);

        // Deck railing
        addDeckRailing(THREE, { startX: -6, endX: 6, y: 3.1, z: 1.9, postCount: 7, postHeight: 0.7 });
        addDeckRailing(THREE, { startX: -6, endX: 6, y: 3.1, z: -1.9, postCount: 7, postHeight: 0.7 });

        // Bow bollards
        var bowBollardGeo = new THREE.CylinderGeometry(0.08, 0.1, 0.25, 8);
        addToShip(new THREE.Mesh(bowBollardGeo, shipMat('#4b5563', { metalness: 0.6 }))).position.set(6, 3.2, 0.5);
        addToShip(new THREE.Mesh(bowBollardGeo.clone(), shipMat('#4b5563', { metalness: 0.6 }))).position.set(6, 3.2, -0.5);

        // Rudder
        addRudder(THREE, -7.3, 0.8, 1.6);
        // Propeller + bulbous bow (kept deep so it only hints through the water)
        addPropeller(THREE, -6.75, 0.8, 0.9);
        addBulbousBow(THREE, 7.9, 0.75, 0.85);
    }

    // ── Passenger: 다층 데크, 넓은 상부구조, 큰 펀넬, 구명정, 레이더돔 ──
    function buildPassenger(THREE, color) {
        addHull(THREE, 'passenger', '#f8fafc', '#8b9096', {
            length: 18, beam: 5.0, depth: 3.0,
            bowFineness: 1.5, sternFullness: 0.6
        }, 3.4);

        // Multi-deck superstructure with window strips
        var deckWidths = [13, 12, 10, 8];
        var deckDepths = [4.5, 4.0, 3.5, 2.8];
        for (var d = 0; d < 4; d++) {
            var dGeo = new THREE.BoxGeometry(deckWidths[d], 1.0, deckDepths[d]);
            var deck = new THREE.Mesh(dGeo, shipMat('#e2e8f0', { roughness: 0.6 }));
            deck.position.set(-0.5 + d * 0.3, 3.4 + d * 1.05, 0);
            addToShip(deck);

            var winStripGeo = new THREE.BoxGeometry(deckWidths[d] - 1, 0.15, deckDepths[d] + 0.02);
            var winStrip = new THREE.Mesh(winStripGeo, shipMat('#fbbf24', { emissive: '#fbbf24', emissiveIntensity: 0.5, roughness: 0.3 }));
            winStrip.position.set(-0.5 + d * 0.3, 3.7 + d * 1.05, 0);
            addToShip(winStrip);

            // Deck railing per level (port & starboard)
            var rlX = -0.5 + d * 0.3;
            var rlY = 3.9 + d * 1.05;
            addDeckRailing(THREE, { startX: rlX - 4, endX: rlX + 4, y: rlY, z: deckDepths[d] / 2 + 0.02, postCount: 5, postHeight: 0.5, color: '#d4d4d8' });
            addDeckRailing(THREE, { startX: rlX - 4, endX: rlX + 4, y: rlY, z: -deckDepths[d] / 2 - 0.02, postCount: 5, postHeight: 0.5, color: '#d4d4d8' });
        }

        // Lifeboat davits (port & starboard, 3 per side on deck 2)
        var lifeboatGeo = new THREE.CylinderGeometry(0.15, 0.2, 1.2, 8);
        lifeboatGeo.rotateZ(Math.PI / 2);
        for (var lb = 0; lb < 3; lb++) {
            var lbPort = new THREE.Mesh(lifeboatGeo, shipMat('#f97316', { roughness: 0.7 }));
            lbPort.position.set(-2 + lb * 2.5, 5.0, 2.3);
            addToShip(lbPort);
            var lbStbd = new THREE.Mesh(lifeboatGeo.clone(), shipMat('#f97316', { roughness: 0.7 }));
            lbStbd.position.set(-2 + lb * 2.5, 5.0, -2.3);
            addToShip(lbStbd);
            // Davit arms
            var davitGeo = new THREE.CylinderGeometry(0.03, 0.03, 1.0, 4);
            addToShip(new THREE.Mesh(davitGeo, shipMat('#71717a', { metalness: 0.5 }))).position.set(-2 + lb * 2.5, 5.6, 2.1);
            addToShip(new THREE.Mesh(davitGeo.clone(), shipMat('#71717a', { metalness: 0.5 }))).position.set(-2 + lb * 2.5, 5.6, -2.1);
        }

        // Bridge
        var bridgeGeo = new THREE.BoxGeometry(3, 1.5, 2.5);
        addToShip(new THREE.Mesh(bridgeGeo, shipMat('#cbd5e1'))).position.set(-1, 8.2, 0);
        // Bridge wings
        var bwGeo = new THREE.BoxGeometry(0.8, 0.6, 0.5);
        addToShip(new THREE.Mesh(bwGeo, shipMat('#cbd5e1'))).position.set(-1, 8.2, 1.7);
        addToShip(new THREE.Mesh(bwGeo.clone(), shipMat('#cbd5e1'))).position.set(-1, 8.2, -1.7);

        var winGeo = new THREE.BoxGeometry(3.02, 0.4, 2.52);
        addToShip(new THREE.Mesh(winGeo, shipMat('#0ea5e9', { emissive: '#0ea5e9', emissiveIntensity: 0.8 }))).position.set(-1, 8.5, 0);

        // Funnel (large, iconic)
        var funnelGeo = new THREE.CylinderGeometry(0.6, 0.8, 3, 12);
        addToShip(new THREE.Mesh(funnelGeo, shipMat(color))).position.set(-3, 8.5, 0);
        var topGeo = new THREE.CylinderGeometry(0.7, 0.6, 0.5, 12);
        addToShip(new THREE.Mesh(topGeo, shipMat('#1e293b'))).position.set(-3, 10.1, 0);

        // Radar dome on top of bridge
        var radarDomeGeo = new THREE.SphereGeometry(0.4, 12, 8);
        addToShip(new THREE.Mesh(radarDomeGeo, shipMat('#e2e8f0', { roughness: 0.3 }))).position.set(-1, 9.3, 0);

        // Mast with antennae
        var mastGeo = new THREE.CylinderGeometry(0.04, 0.06, 2, 6);
        addToShip(new THREE.Mesh(mastGeo, shipMat('#9ca3af', { metalness: 0.5 }))).position.set(-1, 10.0, 0);
        var antGeo = new THREE.CylinderGeometry(0.02, 0.02, 0.6, 4);
        antGeo.rotateX(Math.PI / 2);
        addToShip(new THREE.Mesh(antGeo, shipMat('#a1a1aa'))).position.set(-1, 10.8, 0);

        // Pool area on top deck (cyan rectangle)
        var poolGeo = new THREE.BoxGeometry(1.5, 0.05, 1.2);
        addToShip(new THREE.Mesh(poolGeo, shipMat('#22d3ee', { emissive: '#22d3ee', emissiveIntensity: 0.3, roughness: 0.2 }))).position.set(2, 7.6, 0);

        // Bow mooring
        var bowBollGeo = new THREE.CylinderGeometry(0.08, 0.1, 0.25, 8);
        addToShip(new THREE.Mesh(bowBollGeo, shipMat('#4b5563', { metalness: 0.6 }))).position.set(7.5, 3.1, 0.5);
        addToShip(new THREE.Mesh(bowBollGeo.clone(), shipMat('#4b5563', { metalness: 0.6 }))).position.set(7.5, 3.1, -0.5);

        // Rudder
        addRudder(THREE, -7.75, 0.6, 1.6);
        // Propeller + bulbous bow (kept deep so it only hints through the water)
        addPropeller(THREE, -7.2, 0.8, 1.0);
        addBulbousBow(THREE, 8.4, 0.75, 0.8);
    }

    // ── Fishing: 작은 선체, 아웃리거/붐, 마스트, A프레임, 그물드럼, 항해등 ──
    function buildFishing(THREE, color) {
        addHull(THREE, 'fishing', '#2c5f94', '#4b5563', {
            length: 10, beam: 2.8, depth: 2.0,
            bowFineness: 1.5, sternFullness: 0.8, bulwark: 0.4
        }, 2.5);

        // Bridge (with roof) — white wheelhouse
        var bridgeGeo = new THREE.BoxGeometry(2, 1.8, 2);
        addToShip(new THREE.Mesh(bridgeGeo, shipMat('#dde3e8', { roughness: 0.65 }))).position.set(-2, 3.5, 0);
        var roofGeo = new THREE.BoxGeometry(2.2, 0.1, 2.2);
        addToShip(new THREE.Mesh(roofGeo, shipMat('#52525b'))).position.set(-2, 4.45, 0);

        // Windows (front + sides)
        var winGeo = new THREE.BoxGeometry(0.1, 0.35, 1.5);
        addToShip(new THREE.Mesh(winGeo, shipMat('#38bdf8', { emissive: '#38bdf8', emissiveIntensity: 0.8 }))).position.set(-0.95, 3.7, 0);
        var winSideGeo = new THREE.BoxGeometry(1.2, 0.3, 0.08);
        addToShip(new THREE.Mesh(winSideGeo, shipMat('#38bdf8', { emissive: '#38bdf8', emissiveIntensity: 0.5 }))).position.set(-2, 3.7, 1.02);
        addToShip(new THREE.Mesh(winSideGeo.clone(), shipMat('#38bdf8', { emissive: '#38bdf8', emissiveIntensity: 0.5 }))).position.set(-2, 3.7, -1.02);

        // Mast
        var mastGeo = new THREE.CylinderGeometry(0.04, 0.06, 5, 6);
        addToShip(new THREE.Mesh(mastGeo, shipMat('#9ca3af', { metalness: 0.5 }))).position.set(0, 5.0, 0);

        // Navigation light on mast top
        var navLightGeo = new THREE.SphereGeometry(0.08, 6, 6);
        addToShip(new THREE.Mesh(navLightGeo, shipMat('#22c55e', { emissive: '#22c55e', emissiveIntensity: 1.0 }))).position.set(0, 7.5, 0);

        // Cross-tree on mast
        var crossTreeGeo = new THREE.CylinderGeometry(0.02, 0.02, 1.5, 4);
        crossTreeGeo.rotateX(Math.PI / 2);
        addToShip(new THREE.Mesh(crossTreeGeo, shipMat('#9ca3af', { metalness: 0.5 }))).position.set(0, 6.5, 0);

        // Outrigger booms — thick enough to read in silhouette
        var boomGeo = new THREE.CylinderGeometry(0.06, 0.09, 5, 6);
        var boom1 = new THREE.Mesh(boomGeo, shipMat('#9ca3af', { metalness: 0.5 }));
        boom1.position.set(0, 5.5, 1.5);
        boom1.rotation.x = -0.5;
        boom1.rotation.z = 0.3;
        addToShip(boom1);

        var boom2 = new THREE.Mesh(boomGeo.clone(), shipMat('#9ca3af', { metalness: 0.5 }));
        boom2.position.set(0, 5.5, -1.5);
        boom2.rotation.x = 0.5;
        boom2.rotation.z = 0.3;
        addToShip(boom2);

        // A-frame at stern
        var aFrameGeo = new THREE.CylinderGeometry(0.07, 0.1, 2.5, 6);
        var aFrame1 = new THREE.Mesh(aFrameGeo, shipMat('#fbbf24', { metalness: 0.5 }));
        aFrame1.position.set(-3.8, 3.5, 0.6);
        aFrame1.rotation.z = -0.2;
        addToShip(aFrame1);
        var aFrame2 = new THREE.Mesh(aFrameGeo.clone(), shipMat('#fbbf24', { metalness: 0.5 }));
        aFrame2.position.set(-3.8, 3.5, -0.6);
        aFrame2.rotation.z = -0.2;
        addToShip(aFrame2);
        // A-frame cross bar
        var aCrossGeo = new THREE.CylinderGeometry(0.03, 0.03, 1.3, 4);
        aCrossGeo.rotateX(Math.PI / 2);
        addToShip(new THREE.Mesh(aCrossGeo, shipMat('#fbbf24', { metalness: 0.5 }))).position.set(-4.1, 4.6, 0);

        // Net reel (larger, more detailed)
        var reelGeo = new THREE.CylinderGeometry(0.3, 0.3, 1.5, 10);
        reelGeo.rotateX(Math.PI / 2);
        addToShip(new THREE.Mesh(reelGeo, shipMat('#6b7280', { metalness: 0.4 }))).position.set(-3.5, 2.8, 0);
        // Reel flanges
        var flangeGeo = new THREE.CylinderGeometry(0.45, 0.45, 0.05, 10);
        flangeGeo.rotateX(Math.PI / 2);
        addToShip(new THREE.Mesh(flangeGeo, shipMat('#52525b', { metalness: 0.5 }))).position.set(-3.5, 2.8, 0.75);
        addToShip(new THREE.Mesh(flangeGeo.clone(), shipMat('#52525b', { metalness: 0.5 }))).position.set(-3.5, 2.8, -0.75);

        // Exhaust stack (small)
        var exhaustGeo = new THREE.CylinderGeometry(0.12, 0.15, 0.8, 6);
        addToShip(new THREE.Mesh(exhaustGeo, shipMat('#27272a'))).position.set(-2.5, 4.8, 0);

        // Deck bollards
        var bollGeo = new THREE.CylinderGeometry(0.06, 0.08, 0.2, 6);
        addToShip(new THREE.Mesh(bollGeo, shipMat('#374151', { metalness: 0.6 }))).position.set(3.5, 2.7, 0.8);
        addToShip(new THREE.Mesh(bollGeo.clone(), shipMat('#374151', { metalness: 0.6 }))).position.set(3.5, 2.7, -0.8);

        // Rudder
        addRudder(THREE, -4.2, 0.6, 1.2);
        // Propeller
        addPropeller(THREE, -3.75, 0.7, 0.5);
    }

    // ── Military: 날렵한 선체, 스텔스 상부구조, 무장, CIWS, 헬기패드, 레이더 ──
    function buildMilitary(THREE, color) {
        addHull(THREE, 'military', '#9ca3af', '#4b5563', {
            length: 18, beam: 3.2, depth: 2.5,
            bowFineness: 2.5, sternFullness: 0.5
        }, 2.9);

        // Stealth superstructure (angled facets)
        var superShape = new THREE.Shape();
        superShape.moveTo(-3, -1.3);
        superShape.lineTo(-3, 1.3);
        superShape.lineTo(-2.5, 1.5);
        superShape.lineTo(2.5, 1.5);
        superShape.lineTo(3, 1.3);
        superShape.lineTo(3, -1.3);
        superShape.lineTo(2.5, -1.5);
        superShape.lineTo(-2.5, -1.5);
        superShape.closePath();

        // Uniform haze gray like a real warship — superstructure matches the hull tone
        var superGeo = new THREE.ExtrudeGeometry(superShape, { depth: 2.5, bevelEnabled: false });
        superGeo.rotateX(-Math.PI / 2);
        var superstructure = new THREE.Mesh(superGeo, shipMat('#8a929b', { roughness: 0.65 }));
        superstructure.position.set(-2, 3.0, -1.25);
        addToShip(superstructure);

        // Bridge upper tier
        var bridgeUpperGeo = new THREE.BoxGeometry(3.5, 0.8, 2.5);
        addToShip(new THREE.Mesh(bridgeUpperGeo, shipMat('#959da6', { roughness: 0.65 }))).position.set(-2, 5.7, 0);

        // Windows
        var winGeo = new THREE.BoxGeometry(3.5, 0.2, 2.3);
        addToShip(new THREE.Mesh(winGeo, shipMat('#38bdf8', { emissive: '#38bdf8', emissiveIntensity: 0.6 }))).position.set(-2, 5.9, 0);

        // Forward gun turret (detailed)
        var turretBase = new THREE.CylinderGeometry(0.6, 0.7, 0.5, 12);
        addToShip(new THREE.Mesh(turretBase, shipMat('#4b5563', { metalness: 0.5 }))).position.set(4, 3.3, 0);
        // Gun shield
        var shieldGeo = new THREE.SphereGeometry(0.5, 8, 6, 0, Math.PI, 0, Math.PI / 2);
        shieldGeo.rotateZ(Math.PI / 2);
        addToShip(new THREE.Mesh(shieldGeo, shipMat('#4b5563', { metalness: 0.5 }))).position.set(4.3, 3.5, 0);
        var barrelGeo = new THREE.CylinderGeometry(0.06, 0.08, 2.5, 6);
        barrelGeo.rotateZ(-Math.PI / 2);
        addToShip(new THREE.Mesh(barrelGeo, shipMat('#374151', { metalness: 0.6 }))).position.set(5.5, 3.5, 0);

        // CIWS (close-in weapon system) on stern superstructure
        var ciwsBase = new THREE.CylinderGeometry(0.25, 0.3, 0.4, 8);
        addToShip(new THREE.Mesh(ciwsBase, shipMat('#52525b', { metalness: 0.5 }))).position.set(-4.5, 5.5, 0);
        var ciwsBarrelGeo = new THREE.CylinderGeometry(0.03, 0.04, 1.0, 6);
        ciwsBarrelGeo.rotateZ(-Math.PI / 4);
        addToShip(new THREE.Mesh(ciwsBarrelGeo, shipMat('#374151', { metalness: 0.7 }))).position.set(-4.1, 6.0, 0);
        // CIWS radome
        var ciwsDomeGeo = new THREE.SphereGeometry(0.2, 8, 6);
        addToShip(new THREE.Mesh(ciwsDomeGeo, shipMat('#e2e8f0', { roughness: 0.3 }))).position.set(-4.5, 5.9, 0);

        // Missile launchers (VLS cells — two banks of hatches)
        var vlsGeo = new THREE.BoxGeometry(1.5, 0.15, 1.5);
        addToShip(new THREE.Mesh(vlsGeo, shipMat('#4b5563', { roughness: 0.7 }))).position.set(2, 3.1, 0);
        // VLS cell grid lines
        for (var vi = 0; vi < 3; vi++) {
            var vLineGeo = new THREE.BoxGeometry(1.5, 0.17, 0.02);
            addToShip(new THREE.Mesh(vLineGeo, shipMat('#374151'))).position.set(2, 3.1, -0.5 + vi * 0.5);
        }

        // Mast (taller, lattice-style)
        var mastGeo = new THREE.CylinderGeometry(0.05, 0.08, 4, 6);
        addToShip(new THREE.Mesh(mastGeo, shipMat('#71717a', { metalness: 0.5 }))).position.set(-2, 7.3, 0);
        // Secondary mast strut
        var strutGeo = new THREE.CylinderGeometry(0.03, 0.03, 2.5, 4);
        strutGeo.rotateZ(0.15);
        addToShip(new THREE.Mesh(strutGeo, shipMat('#71717a', { metalness: 0.5 }))).position.set(-1.6, 6.5, 0.3);
        addToShip(new THREE.Mesh(strutGeo.clone(), shipMat('#71717a', { metalness: 0.5 }))).position.set(-1.6, 6.5, -0.3);

        // Radar arrays (phased array panels)
        var radarGeo = new THREE.BoxGeometry(0.08, 1.0, 0.8);
        addToShip(new THREE.Mesh(radarGeo, shipMat('#94a3b8', { metalness: 0.4 }))).position.set(-1.4, 7.5, 0);
        addToShip(new THREE.Mesh(radarGeo.clone(), shipMat('#94a3b8', { metalness: 0.4 }))).position.set(-2.6, 7.5, 0);
        // Rotating radar on top
        var rotRadarGeo = new THREE.BoxGeometry(2, 0.08, 0.5);
        addToShip(new THREE.Mesh(rotRadarGeo, shipMat('#94a3b8', { metalness: 0.4 }))).position.set(-2, 9.2, 0);

        // Funnel (angled, stealth-shaped) — haze gray to match
        var funnelGeo = new THREE.BoxGeometry(1.2, 1.5, 1.8);
        addToShip(new THREE.Mesh(funnelGeo, shipMat('#8a929b', { roughness: 0.65 }))).position.set(-5, 4.5, 0);
        // Funnel top grill
        var grillGeo = new THREE.BoxGeometry(1.0, 0.06, 1.6);
        addToShip(new THREE.Mesh(grillGeo, shipMat('#27272a'))).position.set(-5, 5.28, 0);

        // Helicopter landing pad (stern)
        var heliPadGeo = new THREE.BoxGeometry(3, 0.05, 3);
        addToShip(new THREE.Mesh(heliPadGeo, shipMat('#4b5563', { roughness: 0.8 }))).position.set(-6, 3.0, 0);
        // "H" marking on helipad
        var hMarkGeo = new THREE.BoxGeometry(0.8, 0.06, 0.1);
        addToShip(new THREE.Mesh(hMarkGeo, shipMat('#fbbf24'))).position.set(-6, 3.05, 0.3);
        addToShip(new THREE.Mesh(hMarkGeo.clone(), shipMat('#fbbf24'))).position.set(-6, 3.05, -0.3);
        var hCrossGeo = new THREE.BoxGeometry(0.1, 0.06, 0.7);
        addToShip(new THREE.Mesh(hCrossGeo, shipMat('#fbbf24'))).position.set(-6, 3.05, 0);
        // Helipad safety net
        var netGeo = new THREE.RingGeometry(1.0, 1.05, 16);
        netGeo.rotateX(-Math.PI / 2);
        addToShip(new THREE.Mesh(netGeo, shipMat('#fbbf24', { roughness: 0.9 }))).position.set(-6, 3.06, 0);

        // Deck railing
        addDeckRailing(THREE, { startX: -6, endX: 8, y: 3.0, z: 1.6, postCount: 8, postHeight: 0.6, color: '#71717a' });
        addDeckRailing(THREE, { startX: -6, endX: 8, y: 3.0, z: -1.6, postCount: 8, postHeight: 0.6, color: '#71717a' });

        // Stem bar (sharp bow edge)
        // Twin rudders (warship)
        var twinRudderMat = shipMat('#6b7280', { roughness: 0.7 });
        var rBlade1 = new THREE.BoxGeometry(0.45, 1.4, 0.05);
        addToShip(new THREE.Mesh(rBlade1, twinRudderMat)).position.set(-7.8, 0.8, 0.5);
        addToShip(new THREE.Mesh(rBlade1.clone(), twinRudderMat)).position.set(-7.8, 0.8, -0.5);
        // Sonar dome (instead of bulbous bow)
        var sonarGeo = new THREE.SphereGeometry(0.5, 10, 8);
        sonarGeo.scale(1.5, 0.8, 0.8);
        addToShip(new THREE.Mesh(sonarGeo, shipMat(ANTIFOUL, { roughness: 0.5 }))).position.set(8.9, 1.0, 0);   // 선수 발치 아래
        // Twin screws matching the twin rudders
        addPropeller(THREE, -7.2, 0.8, 0.75, 0.5);
        addPropeller(THREE, -7.2, 0.8, 0.75, -0.5);
    }

    // ── Tug: 짧고 넓은 선체, 큰 브릿지, 예인 장비, 푸시니, 서치라이트 ──
    function buildTug(THREE, color) {
        addHull(THREE, 'tug', '#7a2e25', '#4b5563', {
            length: 8, beam: 3.6, depth: 2.8,
            bowFineness: 0.8, sternFullness: 0.9
        }, 3.0);

        // Push knees — 선수 앞 좌우 두 장(가늘어진 선수 폭 안쪽)
        var kneeGeo = new THREE.BoxGeometry(0.3, 1.5, 0.25);
        var kneeMat = shipMat('#374151', { roughness: 0.8, metalness: 0.3 });
        addToShip(new THREE.Mesh(kneeGeo, kneeMat)).position.set(3.9, 2.6, 0.35);
        addToShip(new THREE.Mesh(kneeGeo, kneeMat)).position.set(3.9, 2.6, -0.35);

        // Bridge (tall, good visibility) — cream wheelhouse over the red hull
        var bridgeGeo = new THREE.BoxGeometry(2.5, 2.8, 2.8);
        addToShip(new THREE.Mesh(bridgeGeo, shipMat('#e6e1d3', { roughness: 0.65 }))).position.set(0, 4.5, 0);
        // Bridge roof
        var roofGeo = new THREE.BoxGeometry(2.8, 0.12, 3.0);
        addToShip(new THREE.Mesh(roofGeo, shipMat('#52525b'))).position.set(0, 5.96, 0);

        // Windows (wrap-around for 360° visibility)
        var winFront = new THREE.BoxGeometry(0.1, 0.5, 2.2);
        addToShip(new THREE.Mesh(winFront, shipMat('#38bdf8', { emissive: '#38bdf8', emissiveIntensity: 0.8 }))).position.set(1.3, 4.8, 0);
        var winBack = new THREE.BoxGeometry(0.1, 0.4, 1.8);
        addToShip(new THREE.Mesh(winBack, shipMat('#38bdf8', { emissive: '#38bdf8', emissiveIntensity: 0.5 }))).position.set(-1.3, 4.8, 0);
        var winSide1 = new THREE.BoxGeometry(2, 0.5, 0.1);
        addToShip(new THREE.Mesh(winSide1, shipMat('#38bdf8', { emissive: '#38bdf8', emissiveIntensity: 0.6 }))).position.set(0, 4.8, 1.45);
        addToShip(new THREE.Mesh(winSide1.clone(), shipMat('#38bdf8', { emissive: '#38bdf8', emissiveIntensity: 0.6 }))).position.set(0, 4.8, -1.45);

        // Searchlight on roof
        var slBaseGeo = new THREE.CylinderGeometry(0.12, 0.15, 0.2, 8);
        addToShip(new THREE.Mesh(slBaseGeo, shipMat('#71717a', { metalness: 0.5 }))).position.set(0.8, 6.15, 0);
        var slLampGeo = new THREE.CylinderGeometry(0.08, 0.12, 0.2, 8);
        slLampGeo.rotateZ(-Math.PI / 2);
        addToShip(new THREE.Mesh(slLampGeo, shipMat('#fbbf24', { emissive: '#fbbf24', emissiveIntensity: 0.4 }))).position.set(1.0, 6.25, 0);

        // Funnel (with rain cap)
        var funnelGeo = new THREE.CylinderGeometry(0.35, 0.4, 1.5, 8);
        addToShip(new THREE.Mesh(funnelGeo, shipMat('#1e293b'))).position.set(-1.5, 5.5, 0);
        var fCapGeo = new THREE.CylinderGeometry(0.4, 0.33, 0.15, 8);
        addToShip(new THREE.Mesh(fCapGeo, shipMat('#0f0f0f'))).position.set(-1.5, 6.3, 0);

        // Mast with antenna
        var mastGeo = new THREE.CylinderGeometry(0.03, 0.04, 1.5, 4);
        addToShip(new THREE.Mesh(mastGeo, shipMat('#9ca3af', { metalness: 0.5 }))).position.set(0, 6.8, 0);
        var antGeo = new THREE.CylinderGeometry(0.02, 0.02, 0.5, 4);
        antGeo.rotateX(Math.PI / 2);
        addToShip(new THREE.Mesh(antGeo, shipMat('#a1a1aa'))).position.set(0, 7.4, 0);

        // Towing winch (larger, detailed)
        var winchGeo = new THREE.CylinderGeometry(0.4, 0.4, 1.2, 10);
        winchGeo.rotateX(Math.PI / 2);
        addToShip(new THREE.Mesh(winchGeo, shipMat('#fbbf24', { metalness: 0.5 }))).position.set(-2.5, 3.3, 0);
        // Winch flanges
        var wFlangeGeo = new THREE.CylinderGeometry(0.55, 0.55, 0.05, 10);
        wFlangeGeo.rotateX(Math.PI / 2);
        addToShip(new THREE.Mesh(wFlangeGeo, shipMat('#d97706', { metalness: 0.5 }))).position.set(-2.5, 3.3, 0.6);
        addToShip(new THREE.Mesh(wFlangeGeo.clone(), shipMat('#d97706', { metalness: 0.5 }))).position.set(-2.5, 3.3, -0.6);

        // Towing bitts
        var bittGeo = new THREE.CylinderGeometry(0.08, 0.08, 0.6, 6);
        addToShip(new THREE.Mesh(bittGeo, shipMat('#374151', { metalness: 0.6 }))).position.set(-3, 3.3, 0.5);
        addToShip(new THREE.Mesh(bittGeo.clone(), shipMat('#374151', { metalness: 0.6 }))).position.set(-3, 3.3, -0.5);

        // Stern tow hook
        var hookGeo = new THREE.TorusGeometry(0.15, 0.04, 6, 8, Math.PI);
        hookGeo.rotateX(Math.PI / 2);
        addToShip(new THREE.Mesh(hookGeo, shipMat('#374151', { metalness: 0.7 }))).position.set(-3.2, 3.4, 0);

        // Tire fenders (rubber bumpers, port & starboard)
        var fenderGeo = new THREE.TorusGeometry(0.25, 0.1, 8, 12);
        var fenderMat = shipMat('#1e293b', { roughness: 0.9 });
        for (var f = -1; f <= 2; f++) {
            var fz = hullHalfBeamAt(f * 1.5) + 0.1;   // 외판에 붙어 매달린다(가늘어진 선수에서도)
            addToShip(new THREE.Mesh(fenderGeo, fenderMat)).position.set(f * 1.5, 2.0, fz);
            addToShip(new THREE.Mesh(fenderGeo, fenderMat)).position.set(f * 1.5, 2.0, -fz);
        }

        // Bow bollards
        var bowBollGeo = new THREE.CylinderGeometry(0.08, 0.1, 0.25, 8);
        addToShip(new THREE.Mesh(bowBollGeo, shipMat('#4b5563', { metalness: 0.6 }))).position.set(2.5, 3.2, 0.8);
        addToShip(new THREE.Mesh(bowBollGeo.clone(), shipMat('#4b5563', { metalness: 0.6 }))).position.set(2.5, 3.2, -0.8);

        // Rudder
        addRudder(THREE, -3.3, 0.6, 1.4);
        // Propeller (oversized for bollard pull, like a real tug)
        addPropeller(THREE, -2.9, 0.7, 0.7);
    }

    // ── Generic/Unknown: 소형 다목적 선박 — 둥근 선체, 중앙 캐빈, 작업 데크, 레일링 ──
    function buildGenericShip(THREE, color) {
        addHull(THREE, 'other', '#454c54', '#52525b', {
            length: 11, beam: 3.2, depth: 2.5,
            bowFineness: 1.2, sternFullness: 0.7
        }, 2.8);

        // Bulwark (raised edges around deck)
        var bulwarkGeo = new THREE.BoxGeometry(9, 0.35, 0.06);
        addToShip(new THREE.Mesh(bulwarkGeo, shipMat('#cbd5e1', { roughness: 0.7 }))).position.set(0, 3.05, 1.6);
        addToShip(new THREE.Mesh(bulwarkGeo.clone(), shipMat('#cbd5e1', { roughness: 0.7 }))).position.set(0, 3.05, -1.6);

        // Center cabin (box + slanted roof)
        var cabinGeo = new THREE.BoxGeometry(3, 1.8, 2.4);
        addToShip(new THREE.Mesh(cabinGeo, shipMat('#e8e8e8'))).position.set(0, 3.9, 0);

        // Slanted roof
        var roofGeo = new THREE.BoxGeometry(3.4, 0.15, 2.8);
        addToShip(new THREE.Mesh(roofGeo, shipMat('#71717a'))).position.set(0, 4.9, 0);

        // Windows — wrap-around
        var winFrontGeo = new THREE.BoxGeometry(0.08, 0.5, 2.0);
        addToShip(new THREE.Mesh(winFrontGeo, shipMat('#38bdf8', { emissive: '#38bdf8', emissiveIntensity: 0.6 }))).position.set(1.5, 4.0, 0);
        var winSide1 = new THREE.BoxGeometry(2.0, 0.5, 0.08);
        addToShip(new THREE.Mesh(winSide1, shipMat('#38bdf8', { emissive: '#38bdf8', emissiveIntensity: 0.6 }))).position.set(0, 4.0, 1.2);
        addToShip(new THREE.Mesh(winSide1.clone(), shipMat('#38bdf8', { emissive: '#38bdf8', emissiveIntensity: 0.6 }))).position.set(0, 4.0, -1.2);

        // Antenna on roof
        var antGeo = new THREE.CylinderGeometry(0.03, 0.03, 1.2, 4);
        addToShip(new THREE.Mesh(antGeo, shipMat('#a1a1aa'))).position.set(-0.5, 5.6, 0);
        // Navigation light on antenna
        var navLightGeo = new THREE.SphereGeometry(0.06, 6, 6);
        addToShip(new THREE.Mesh(navLightGeo, shipMat('#22c55e', { emissive: '#22c55e', emissiveIntensity: 1.0 }))).position.set(-0.5, 6.2, 0);

        // Exhaust pipe
        var exhaustGeo = new THREE.CylinderGeometry(0.1, 0.12, 0.6, 6);
        addToShip(new THREE.Mesh(exhaustGeo, shipMat('#27272a'))).position.set(-1.2, 5.2, 0);

        // Forward bollards
        for (var fb = 0; fb < 2; fb++) {
            var bollGeo = new THREE.CylinderGeometry(0.12, 0.15, 0.4, 8);
            addToShip(new THREE.Mesh(bollGeo, shipMat('#71717a', { metalness: 0.5 }))).position.set(4 - fb * 1.5, 3.1, 0);
        }

        // Railing around deck (port & starboard)
        addDeckRailing(THREE, { startX: -4, endX: 4, y: 2.9, z: 1.6, postCount: 5, postHeight: 0.8 });
        addDeckRailing(THREE, { startX: -4, endX: 4, y: 2.9, z: -1.6, postCount: 5, postHeight: 0.8 });

        // Stern railing (across beam)
        var sternRailMat = shipMat('#a1a1aa', { metalness: 0.4, roughness: 0.6 });
        var sRailPostGeo = new THREE.CylinderGeometry(0.02, 0.025, 0.8, 4);
        for (var sp = -1; sp <= 1; sp++) {
            addToShip(new THREE.Mesh(sRailPostGeo, sternRailMat)).position.set(-4.5, 3.3, sp * 1.0);
        }
        var sTopGeo = new THREE.CylinderGeometry(0.015, 0.015, 2.2, 4);
        sTopGeo.rotateX(Math.PI / 2);
        addToShip(new THREE.Mesh(sTopGeo, sternRailMat)).position.set(-4.5, 3.7, 0);
        var sMidGeo = new THREE.CylinderGeometry(0.012, 0.012, 2.2, 4);
        sMidGeo.rotateX(Math.PI / 2);
        addToShip(new THREE.Mesh(sMidGeo, sternRailMat)).position.set(-4.5, 3.3, 0);

        // Deck equipment (small crane/davit)
        var davitGeo = new THREE.CylinderGeometry(0.04, 0.05, 1.5, 6);
        davitGeo.rotateZ(0.3);
        addToShip(new THREE.Mesh(davitGeo, shipMat('#71717a', { metalness: 0.5 }))).position.set(2.5, 3.6, 0.8);

        // Rudder
        addRudder(THREE, -4.6, 0.6, 1.2);
        // Propeller
        addPropeller(THREE, -4.1, 0.7, 0.6);
    }

    // ── startAnimation() ──

    // 모형 L/B → 실제 선형 L/B(유조선 ~5.5, 컨테이너선 ~6.5, 여객선 ~6, 군함 ~8, 예인선 ~2.5)
    var BEAM_SCALE = { tanker: 0.75, cargo: 0.7, passenger: 0.6, fishing: 0.85, military: 0.7, tug: 1.0, other: 0.8 };

    // 흘수선 높이(배 좌표) — 횡요 화면이 배를 이만큼 물에 담근다
    function waterlineY(type) { return (HULL_DIMS[type] || HULL_DIMS.other).wlY; }

    // ── 선박 모델 하나를 만든다 (횡요 시뮬레이터·상세 미리보기 공용) ──
    function buildShipModel(type, color, name, ship) {
        var THREE = window.THREE;
        var group = new THREE.Group();
        color = color || (window.SHIP_COLORS && window.SHIP_COLORS[type]) || '#6b7280';
        _currentGroup = group;
        _shipName = name || (ship && ship.name) || null;
        _shipInfo = ship || (name ? { name: name } : null);
        hullMeshRef = null;
        _decalProxy = null;
        _hullPlan = null;

        switch (type) {
            case 'tanker':    buildTanker(THREE, color); break;
            case 'cargo':     buildCargo(THREE, color); break;
            case 'passenger': buildPassenger(THREE, color); break;
            case 'fishing':   buildFishing(THREE, color); break;
            case 'military':  buildMilitary(THREE, color); break;
            case 'tug':       buildTug(THREE, color); break;
            default:          buildGenericShip(THREE, color); break;
        }

        addHullIdentity(THREE, type);
        // 길이:폭을 실제 선형에 가깝게(원래 모형은 뚱뚱하다) — 갑판 위 장비까지 같이 좁힌다
        group.scale.z = BEAM_SCALE[type] || BEAM_SCALE.other;
        _currentGroup = null;
        return group;
    }

    // ── Ship type key resolver ──
    function getShipTypeKey(ship) {
        if (!ship || !ship.type) return 'other';
        var t = ship.type.toLowerCase();
        if (t.indexOf('cargo') !== -1) return 'cargo';
        if (t.indexOf('tanker') !== -1) return 'tanker';
        if (t.indexOf('passenger') !== -1) return 'passenger';
        if (t.indexOf('fishing') !== -1) return 'fishing';
        if (t.indexOf('military') !== -1) return 'military';
        if (t.indexOf('tug') !== -1) return 'tug';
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

    return {
        buildShipModel: buildShipModel,
        getShipTypeKey: getShipTypeKey,
        setEnvMap: setEnvMap,
        modelFor: modelFor,
        waterlineY: waterlineY,
        beamScale: function (type) { return BEAM_SCALE[type] || BEAM_SCALE.other; }
    };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = ShipBuilders;   // node:test
