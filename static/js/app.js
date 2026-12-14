// ── Maritime OSINT Sentry — App Entry Point ──
// Shared global state declarations. All variables use `var` or `window.x`
// so they are accessible across all script files loaded via <script> tags.

// ── Shared severity palette (single source = CSS --sev-* tokens) ──
// Read once at load so JS-driven colors (map markers, Cesium, badges) track the
// SAME tokens as CSS. To retint danger/warning/caution, edit :root --sev-* once
// and both CSS and JS update together.
var SEV = (function () {
    var cs = getComputedStyle(document.documentElement);
    function v(name, fallback) { return (cs.getPropertyValue(name) || '').trim() || fallback; }
    return {
        danger:  v('--sev-danger',  '#ef4444'),
        warning: v('--sev-warning', '#ec7a2c'),
        caution: v('--sev-caution', '#d9a441'),
    };
})();
window.SEV = SEV;

var currentMapMode = '3d';
var leafletMap = null;
var viewer = null; // set in map-cesium.js
var shipDataMap = DataService.ships;
var shipDataSources = {};
// Primitive Collection 참조 (신규)
var shipBillboards = {};      // { type: BillboardCollection }
var shipLabels = {};           // { type: LabelCollection }
var shipBillboardMap = {};     // { mmsi: Billboard }
var shipLabelMap = {};         // { mmsi: Label }
var shipCogLines = null;       // PolylineCollection (COG 방향선)
var shipCogLineMap = {};       // { mmsi: Polyline }
var SHIP_TYPES = ['cargo', 'tanker', 'passenger', 'fishing', 'military', 'tug', 'other'];
var SHIP_COLORS = {
    // 차가운 계열·낮은 채도 — 따뜻한 색(금·주황·빨강)은 위험도 전용 (spec §6.3)
    cargo: '#7cc49c',
    tanker: '#b496e6',
    passenger: '#6fb7ef',
    fishing: '#5ccfc6',
    military: '#c3cde0',
    tug: '#9ca8ff',
    other: '#7d8796'
};

// Aircraft type system
var AIRCRAFT_TYPES = ['civilian', 'military', 'helicopter', 'other'];
var AIRCRAFT_COLORS = {
    civilian:   '#8b5cf6',
    military:   '#e2e8f0',
    helicopter: '#67e8f9',
    other:      '#9ca3af'
};

var aircraftDataMap = DataService.aircraft;
var aircraftBillboards = {};      // { type: BillboardCollection }
var aircraftLabels = {};           // { type: LabelCollection }
var aircraftBillboardMap = {};     // { icao24: Billboard }
var aircraftLabelMap = {};         // { icao24: Label }

var satDataSource = null; // set in map-cesium.js
var _satRecCache = {};
var SAT_COLORS = {
    military_recon: '#c4b5fd',
    military_sar: '#67e8f9',
    sar: '#67e8f9',
    sigint: '#93c5fd',
    navigation: '#86efac',
    early_warning: '#818cf8',
    space_station: '#e2e8f0',
    commercial_imaging: '#94a3b8',
};

var proximityDataSource = null; // set in map-cesium.js
// Proximity Primitive Collections (신규)
var proximityLines = null;     // PolylineCollection
var proximityLabels = null;    // LabelCollection
var proximityCogLines = null;  // PolylineCollection
var proximityCpaPoints = null; // PointPrimitiveCollection
var proximityCpaLabels = null; // LabelCollection
var proximityMap = {};         // { targetMmsi: { line, label, cogSel, cogTgt, cpaPoint, cpaLabel } }
var selectedProximityMmsi = null;
var collisionTargetMmsi = null;
var latestWsShipsMmsis = DataService.latestShipMmsis;
var collisionData = DataService.collision;
var collisionActiveTab = 'ml';   // 지구·배지와 같은 AI 기준 목록부터
var mlRiskFilter = null;
var distRiskFilter = null;
var timeMode = 'live';
var _lastShipsData = null; // 마지막 WebSocket 선박 데이터 캐시 (카메라 이동 후 리렌더용)

// Leaflet shared state
var leafletInitialized = false;
var leafletShipMarkers = {};
var leafletShipLayerGroups = {};
var leafletCollisionLines = {};
var leafletSatMarkers = {};
var leafletSatTracks = {};
var leafletSatFootprints = {};

// Proximity shared state
var lastProximityUpdate = 0;
var proximityMissCount = 0;
var PROXIMITY_RADIUS_NM = 10;
var PROXIMITY_MAX_COUNT = 10;
var PROXIMITY_THROTTLE_MS = 2000;

// ML risk colors and labels (shared between collision and proximity)
var ML_RISK_COLORS = {
    3: SEV.danger,
    2: SEV.warning,
    1: SEV.caution,
    0: '#10b981',
};
var ML_RISK_LABELS = { 3: '위험', 2: '경고', 1: '주의' };

// Ship 3D Model state
var ship3dDataSource = null;       // CustomDataSource for 3D model entities
var ship3dEntityMap = {};          // { mmsi: Entity }
var ship3dEnabled = false;         // whether 3D models are currently shown
var SHIP_3D_HEIGHT_THRESHOLD = 0;  // disabled — 3D models submerge into terrain, fix later
var SHIP_3D_MAX_COUNT = 25;        // max simultaneous 3D model entities
var SHIP_3D_MODEL_URL = 'models/ships/cargo.glb';
