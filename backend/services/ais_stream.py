"""
AIS Stream WebSocket client for real-time maritime vessel tracking.
Connects to aisstream.io and maintains a live dictionary of global vessel positions.
"""

import itertools
import json
import logging
import math
import os
import threading
import time
from datetime import UTC, datetime

from backend.data_platform.capture import capture_message, close_journal
from backend.services.metrics import ais_messages_total, ais_vessels_active, alerts_fired_total

from . import history_writer

logger = logging.getLogger(__name__)

from backend.config import AIS_BOUNDING_BOX, AIS_DISABLED, AIS_KEY, AIS_WS_URL

API_KEY = AIS_KEY


# AIS vessel type code classification
# See: https://coast.noaa.gov/data/marinecadastre/ais/VesselTypeCodes2018.pdf
def classify_vessel(ais_type: int, mmsi: int) -> str:
    """Classify a vessel by its AIS type code into a rendering category."""
    if 80 <= ais_type <= 89:
        return "tanker"  # Oil/Chemical/Gas tankers → RED
    if 70 <= ais_type <= 79:
        return "cargo"  # Cargo ships, container vessels → RED
    if 60 <= ais_type <= 69:
        return "passenger"  # Cruise ships, ferries → GRAY
    if ais_type in (36, 37):
        return "yacht"  # Sailing/Pleasure craft → DARK BLUE
    if ais_type == 35:
        return "military_vessel"  # Military → YELLOW
    # MMSI-based military detection: military MMSIs often start with certain prefixes
    mmsi_str = str(mmsi)
    if mmsi_str.startswith(("3380", "3381")):
        return "military_vessel"  # US Navy
    if ais_type in (30, 31, 32, 33, 34):
        return "fishing"  # Fishing, towing, dredging, diving, etc.
    if ais_type in (52,):
        return "tug"  # Tug
    if ais_type in (50, 51, 53, 54, 55, 56, 57, 58, 59):
        return "other"  # Pilot, SAR, port tender, etc.
    return "unknown"  # Not yet classified — will update when ShipStaticData arrives


# Korean labels for vessel categories — used in user-facing alert messages
VESSEL_TYPE_KO = {
    "cargo": "화물선",
    "tanker": "탱커",
    "passenger": "여객선",
    "fishing": "어선",
    "military_vessel": "군함",
    "yacht": "요트",
    "tug": "예인선",
    "other": "기타",
    "unknown": "미상",
}


def vessel_type_ko(v_type: str) -> str:
    return VESSEL_TYPE_KO.get(v_type, v_type or "미상")


# AIS Navigational Status codes → human-readable
_NAV_STATUS_MAP = {
    0: "기관 항해 중",
    1: "정박 중",
    2: "조종 불능",
    3: "조종 제한",
    4: "흘수 제한",
    5: "계류 중",
    6: "좌초",
    7: "조업 중",
    8: "범선 항해 중",
    11: "예인 중",
    12: "추진 중",
    14: "AIS-SART",
    15: "",  # Not defined / default
}

# MMSI Maritime Identification Digit (MID) → Country mapping
# First 3 digits of MMSI (for 9-digit MMSIs) encode the flag state
MID_COUNTRY = {
    201: "Albania",
    202: "Andorra",
    203: "Austria",
    204: "Portugal",
    205: "Belgium",
    206: "Belarus",
    207: "Bulgaria",
    208: "Vatican",
    209: "Cyprus",
    210: "Cyprus",
    211: "Germany",
    212: "Cyprus",
    213: "Georgia",
    214: "Moldova",
    215: "Malta",
    216: "Armenia",
    218: "Germany",
    219: "Denmark",
    220: "Denmark",
    224: "Spain",
    225: "Spain",
    226: "France",
    227: "France",
    228: "France",
    229: "Malta",
    230: "Finland",
    231: "Faroe Islands",
    232: "United Kingdom",
    233: "United Kingdom",
    234: "United Kingdom",
    235: "United Kingdom",
    236: "Gibraltar",
    237: "Greece",
    238: "Croatia",
    239: "Greece",
    240: "Greece",
    241: "Greece",
    242: "Morocco",
    243: "Hungary",
    244: "Netherlands",
    245: "Netherlands",
    246: "Netherlands",
    247: "Italy",
    248: "Malta",
    249: "Malta",
    250: "Ireland",
    251: "Iceland",
    252: "Liechtenstein",
    253: "Luxembourg",
    254: "Monaco",
    255: "Portugal",
    256: "Malta",
    257: "Norway",
    258: "Norway",
    259: "Norway",
    261: "Poland",
    263: "Portugal",
    264: "Romania",
    265: "Sweden",
    266: "Sweden",
    267: "Slovakia",
    268: "San Marino",
    269: "Switzerland",
    270: "Czech Republic",
    271: "Turkey",
    272: "Ukraine",
    273: "Russia",
    274: "North Macedonia",
    275: "Latvia",
    276: "Estonia",
    277: "Lithuania",
    278: "Slovenia",
    301: "Anguilla",
    303: "Alaska",
    304: "Antigua",
    305: "Antigua",
    306: "Netherlands Antilles",
    307: "Aruba",
    308: "Bahamas",
    309: "Bahamas",
    310: "Bermuda",
    311: "Bahamas",
    312: "Belize",
    314: "Barbados",
    316: "Canada",
    319: "Cayman Islands",
    321: "Costa Rica",
    323: "Cuba",
    325: "Dominica",
    327: "Dominican Republic",
    329: "Guadeloupe",
    330: "Grenada",
    331: "Greenland",
    332: "Guatemala",
    334: "Honduras",
    336: "Haiti",
    338: "United States",
    339: "Jamaica",
    341: "Saint Kitts",
    343: "Saint Lucia",
    345: "Mexico",
    347: "Martinique",
    348: "Montserrat",
    350: "Nicaragua",
    351: "Panama",
    352: "Panama",
    353: "Panama",
    354: "Panama",
    355: "Panama",
    356: "Panama",
    357: "Panama",
    358: "Puerto Rico",
    359: "El Salvador",
    361: "Saint Pierre",
    362: "Trinidad",
    364: "Turks and Caicos",
    366: "United States",
    367: "United States",
    368: "United States",
    369: "United States",
    370: "Panama",
    371: "Panama",
    372: "Panama",
    373: "Panama",
    374: "Panama",
    375: "Saint Vincent",
    376: "Saint Vincent",
    377: "Saint Vincent",
    378: "British Virgin Islands",
    379: "US Virgin Islands",
    401: "Afghanistan",
    403: "Saudi Arabia",
    405: "Bangladesh",
    408: "Bahrain",
    410: "Bhutan",
    412: "China",
    413: "China",
    414: "China",
    416: "Taiwan",
    417: "Sri Lanka",
    419: "India",
    422: "Iran",
    423: "Azerbaijan",
    425: "Iraq",
    428: "Israel",
    431: "Japan",
    432: "Japan",
    434: "Turkmenistan",
    436: "Kazakhstan",
    437: "Uzbekistan",
    438: "Jordan",
    440: "South Korea",
    441: "South Korea",
    443: "Palestine",
    445: "North Korea",
    447: "Kuwait",
    450: "Lebanon",
    451: "Kyrgyzstan",
    453: "Macao",
    455: "Maldives",
    457: "Mongolia",
    459: "Nepal",
    461: "Oman",
    463: "Pakistan",
    466: "Qatar",
    468: "Syria",
    470: "UAE",
    472: "Tajikistan",
    473: "Yemen",
    475: "Tonga",
    477: "Hong Kong",
    478: "Bosnia",
    501: "Antarctica",
    503: "Australia",
    506: "Myanmar",
    508: "Brunei",
    510: "Micronesia",
    511: "Palau",
    512: "New Zealand",
    514: "Cambodia",
    515: "Cambodia",
    516: "Christmas Island",
    518: "Cook Islands",
    520: "Fiji",
    523: "Cocos Islands",
    525: "Indonesia",
    529: "Kiribati",
    531: "Laos",
    533: "Malaysia",
    536: "Northern Mariana Islands",
    538: "Marshall Islands",
    540: "New Caledonia",
    542: "Niue",
    544: "Nauru",
    546: "French Polynesia",
    548: "Philippines",
    553: "Papua New Guinea",
    555: "Pitcairn",
    557: "Solomon Islands",
    559: "American Samoa",
    561: "Samoa",
    563: "Singapore",
    564: "Singapore",
    565: "Singapore",
    566: "Singapore",
    567: "Thailand",
    570: "Tonga",
    572: "Tuvalu",
    574: "Vietnam",
    576: "Vanuatu",
    577: "Vanuatu",
    578: "Wallis and Futuna",
    601: "South Africa",
    603: "Angola",
    605: "Algeria",
    607: "Benin",
    609: "Botswana",
    610: "Burundi",
    611: "Cameroon",
    612: "Cape Verde",
    613: "Central African Republic",
    615: "Congo",
    616: "Comoros",
    617: "DR Congo",
    618: "Ivory Coast",
    619: "Djibouti",
    620: "Egypt",
    621: "Equatorial Guinea",
    622: "Ethiopia",
    624: "Eritrea",
    625: "Gabon",
    626: "Gambia",
    627: "Ghana",
    629: "Guinea",
    630: "Guinea-Bissau",
    631: "Kenya",
    632: "Lesotho",
    633: "Liberia",
    634: "Liberia",
    635: "Liberia",
    636: "Liberia",
    637: "Libya",
    642: "Madagascar",
    644: "Malawi",
    645: "Mali",
    647: "Mauritania",
    649: "Mauritius",
    650: "Mozambique",
    654: "Namibia",
    655: "Niger",
    656: "Nigeria",
    657: "Guinea",
    659: "Rwanda",
    660: "Senegal",
    661: "Sierra Leone",
    662: "Somalia",
    663: "South Africa",
    664: "Sudan",
    667: "Tanzania",
    668: "Togo",
    669: "Tunisia",
    670: "Uganda",
    671: "Egypt",
    672: "Tanzania",
    674: "Zambia",
    675: "Zimbabwe",
    676: "Comoros",
    677: "Tanzania",
}


def get_country_from_mmsi(mmsi: int) -> str:
    """Look up flag state from MMSI Maritime Identification Digit."""
    mmsi_str = str(mmsi)
    if len(mmsi_str) == 9:
        mid = int(mmsi_str[:3])
        return MID_COUNTRY.get(mid, "UNKNOWN")
    return "UNKNOWN"


# Global vessel store: MMSI → vessel dict
_vessels: dict[int, dict] = {}
_vessels_lock = threading.Lock()
_ws_thread: threading.Thread | None = None
_ws_running = False
_ws_process = None  # 현재 떠 있는 node ais_proxy 프로세스 핸들 (종료 시 kill 용)
# Interruptible reconnect-backoff wait — set by stop_ais_stream() so the loop
# wakes immediately instead of blocking in time.sleep().
_ws_stop_event = threading.Event()

# -----------------------------------------------------------------------
# Anomaly Detection — alert queue for Live Feed
# -----------------------------------------------------------------------
import collections

_alert_queue: collections.deque = collections.deque(maxlen=200)
_alert_lock = threading.Lock()

# Track per-vessel previous state for change detection
_vessel_prev: dict[int, dict] = {}  # mmsi → {sog, destination, last_seen}

# Cooldown: don't re-alert for same vessel within N seconds
_alert_cooldown: dict[str, float] = {}  # f"{mmsi}_{alert_type}" → last_alert_ts
_ALERT_COOLDOWN_S = 300  # 5 minutes

# -----------------------------------------------------------------------
# Dark Ship 추적 — 신호두절 30분 경과 시 진입, 복귀/12시간 경과 시 해제
# -----------------------------------------------------------------------
_dark_vessels: dict[int, dict] = {}  # mmsi → {mmsi, name, lat, lng, vessel_type, lost_at}
_DARK_ENTER_S = 1800  # 30분 미수신 → 다크 진입 (기존 warn_cutoff와 동일 기준)
_DARK_MAX_AGE_S = 12 * 3600  # 12시간 경과 → 추적 포기
_DARK_MAX_RADIUS_NM = 50  # 반경이 이 값을 넘으면 조회 결과에서 제외
_DARK_ELIGIBLE_TYPES = ("military_vessel", "cargo", "tanker")
_SPEED_CEILING_KN = {
    "military_vessel": 35,
    "cargo": 24,
    "tanker": 20,
}
_DEFAULT_SPEED_CEILING_KN = 20

# 예측 위치·반경 — UniTower learn/trajectory.py 결과(부산 해역 실제 AIS 2,574척, 6/15 이후 평가):
# 추측 항법(마지막 침로·속력 그대로)의 오차가 80% 안에 드는 반경(m), 끊긴 뒤 분. 반경 = 이 값 × max(1, 속력 / 학습 표본 중앙 속력).
# 최고 속력 × 경과 시간(이전 방식)은 '갈 수 있는 끝'이라 실제보다 크게 넓었다 — 그건 상한(radius_max_nm)으로만 둔다.
# ponytail: 부산 항만 근처 데이터라 원양 대형선엔 어긋날 수 있다 — 해역별로 다시 재면 표만 바꾼다(XGBoost 는 한국 해역에만 붙일 예정).
_DR_R80_M = ((10, 1208), (20, 3026), (30, 5144), (45, 8713), (60, 12441), (90, 19659), (120, 27450))
_DR_REF_SOG_KN = 8.7  # 학습 표본 중앙 속력(4.5 m/s)
_DR_MIN_SOG_KN = 1.0  # 이보다 느리면 멈춘 배 — 마지막 위치를 중심으로


def _dr_r80_m(minutes: float) -> float:
    """끊긴 뒤 minutes 분의 80% 반경(m) — 표 사이는 직선, 120분 뒤는 마지막 기울기로 늘린다"""
    pts = _DR_R80_M
    if minutes <= pts[0][0]:
        return pts[0][1] * minutes / pts[0][0]
    for (m0, r0), (m1, r1) in itertools.pairwise(pts):
        if minutes <= m1:
            return r0 + (r1 - r0) * (minutes - m0) / (m1 - m0)
    (m0, r0), (m1, r1) = pts[-2], pts[-1]
    return r1 + (r1 - r0) / (m1 - m0) * (minutes - m1)


def _dark_entry(mmsi: int, v: dict, lat: float, lng: float, v_type: str, lost_at: float) -> dict:
    """다크 추적 항목 — 끊긴 순간의 침로·속력까지(예측 위치용). 두 등록 경로(신호 소실 검사·수신 루프 정리)가 같이 쓴다"""
    return {
        "mmsi": mmsi,
        "name": v.get("name", "UNKNOWN"),
        "lat": lat,
        "lng": lng,
        "vessel_type": v_type,
        "sog": v.get("sog", 0) or 0,
        "cog": v.get("cog", 0) or 0,
        "lost_at": lost_at,
    }


def _dead_reckon(lat: float, lng: float, sog_kn: float, cog_deg: float, elapsed_s: float) -> tuple[float, float]:
    """마지막 침로·속력으로 elapsed_s 초 직진한 위치(평면 근사 — 수십 km 안에서 충분)"""
    if sog_kn < _DR_MIN_SOG_KN:
        return lat, lng
    d = sog_kn * 0.514444 * elapsed_s
    c = math.radians(cog_deg)
    return (lat + d * math.cos(c) / 111320, lng + d * math.sin(c) / (111320 * math.cos(math.radians(lat))))


def _maybe_alert(alert_type: str, mmsi: int, data: dict):
    """Push an anomaly alert to the queue with cooldown."""
    key = f"{mmsi}_{alert_type}"
    now = time.time()
    with _alert_lock:
        if now - _alert_cooldown.get(key, 0) < _ALERT_COOLDOWN_S:
            return
        _alert_cooldown[key] = now
        _alert_queue.append(
            {
                "id": f"{alert_type}_{mmsi}_{int(now)}",
                "type": alert_type,
                "mmsi": mmsi,
                "ts": datetime.now(UTC).isoformat(),
                **data,
            }
        )
        alerts_fired_total.labels(alert_type=alert_type).inc()


def get_alerts(max_count: int = 50) -> list[dict]:
    """Return the most recent anomaly alerts (newest first)."""
    with _alert_lock:
        return list(reversed(list(_alert_queue)))[:max_count]


def check_signal_loss():
    """Scan for vessels that stopped transmitting (called periodically).
    Also maintains the dark-ship tracking list (see get_dark_vessels)."""
    now = time.time()
    cutoff = now - 3600  # 60 minutes = signal lost
    warn_cutoff = now - _DARK_ENTER_S  # 30 minutes = warn / dark-ship entry threshold
    with _vessels_lock:
        for mmsi, v in list(_vessels.items()):
            updated = v.get("_updated", now)
            name = v.get("name", "UNKNOWN")
            lat = v.get("lat")
            lng = v.get("lng")
            if lat is None or lng is None:
                continue
            minutes_ago = int((now - updated) / 60)
            v_type = v.get("type", "unknown")
            is_dark_eligible = v_type in _DARK_ELIGIBLE_TYPES
            if updated < warn_cutoff and is_dark_eligible:
                _maybe_alert(
                    "signal_lost",
                    mmsi,
                    {
                        "name": name,
                        "lat": lat,
                        "lng": lng,
                        "minutes_ago": minutes_ago,
                        "vessel_type": v_type,
                        "country": get_country_from_mmsi(mmsi),
                        "message": f"마지막 수신 {minutes_ago}분 전",
                        "severity": "high" if updated < cutoff else "medium",
                    },
                )
                if mmsi not in _dark_vessels:
                    _dark_vessels[mmsi] = _dark_entry(mmsi, v, lat, lng, v_type, updated)
            elif mmsi in _dark_vessels:
                del _dark_vessels[mmsi]  # 신호 복귀

        for stale_mmsi in list(_dark_vessels.keys()):
            if now - _dark_vessels[stale_mmsi]["lost_at"] > _DARK_MAX_AGE_S:
                del _dark_vessels[stale_mmsi]


def dark_view(d: dict, elapsed_s: float) -> dict | None:
    """다크 추적 항목 하나 → 화면용(예측 위치·80% 반경·상한). 반경이 너무 커지면 None. 실시간·과거 재생이 같이 쓴다"""
    ceiling = _SPEED_CEILING_KN.get(d["vessel_type"], _DEFAULT_SPEED_CEILING_KN)
    radius_max_nm = elapsed_s / 3600 * ceiling
    sog = d.get("sog", 0)
    radius_nm = min(radius_max_nm, _dr_r80_m(elapsed_s / 60) * max(1.0, sog / _DR_REF_SOG_KN) / 1852)
    if radius_nm > _DARK_MAX_RADIUS_NM:
        return None
    pred_lat, pred_lng = _dead_reckon(d["lat"], d["lng"], sog, d.get("cog", 0), elapsed_s)
    return {
        "mmsi": d["mmsi"],
        "name": d["name"],
        "lat": d["lat"],
        "lng": d["lng"],
        "vessel_type": d["vessel_type"],
        "sog": sog,  # 끊길 때 속력(노트)·침로 — UniTower 단서로 보낼 때
        "cog": d.get("cog", 0),
        "lost_at": datetime.fromtimestamp(d["lost_at"], tz=UTC).isoformat(),
        "minutes_dark": int(elapsed_s / 60),
        "pred_lat": round(pred_lat, 5),  # 예측 위치(추측 항법) — 반경 원의 중심
        "pred_lng": round(pred_lng, 5),
        "radius_nm": round(radius_nm, 1),  # 80% 가 드는 반경(실측)
        "radius_max_nm": round(radius_max_nm, 1),  # 최고 속력으로 갈 수 있는 끝(상한)
    }


def get_dark_vessels() -> list[dict]:
    """현재 다크 상태인 선박 목록(dark_view 형식). 반경이 _DARK_MAX_RADIUS_NM 초과인 항목은 제외."""
    now = time.time()
    with _vessels_lock:
        items = [(d, now - d["lost_at"]) for d in _dark_vessels.values()]
    return [v for d, e in items if e >= _DARK_ENTER_S and (v := dark_view(d, e))]


CACHE_FILE = os.path.join(os.path.dirname(__file__), "ais_cache.json")


def _save_cache():
    """Save vessel data to disk for persistence across restarts."""
    try:
        with _vessels_lock:
            # Convert int keys to strings for JSON
            data = {str(k): v for k, v in _vessels.items()}
        with open(CACHE_FILE, "w") as f:
            json.dump(data, f)
        logger.info(f"AIS cache saved: {len(data)} vessels")
    except Exception as e:
        logger.error(f"Failed to save AIS cache: {e}")


def _load_cache():
    """Load vessel data from disk on startup."""
    if not os.path.exists(CACHE_FILE):
        return
    try:
        with open(CACHE_FILE, "r") as f:
            data = json.load(f)
        now = time.time()
        stale_cutoff = now - 3600  # Accept vessels up to 1 hour old on restart
        loaded = 0
        with _vessels_lock:
            for k, v in data.items():
                if v.get("_updated", 0) > stale_cutoff:
                    _vessels[int(k)] = v
                    loaded += 1
        logger.info(f"AIS cache loaded: {loaded} vessels from disk")
    except Exception as e:
        logger.error(f"Failed to load AIS cache: {e}")


def get_all_vessel_metadata() -> dict[int, dict]:
    """Get metadata for all tracked vessels as a dict keyed by MMSI."""
    with _vessels_lock:
        return {
            mmsi: {
                "name": v.get("name", "UNKNOWN"),
                "type": v.get("type", "unknown"),
                "country": get_country_from_mmsi(mmsi),
            }
            for mmsi, v in _vessels.items()
            if v.get("name")  # Only vessels with known metadata
        }


def get_ais_vessels() -> list[dict]:
    """Return a snapshot of tracked AIS vessels, excluding 'other' type, pruning stale."""
    now = time.time()
    stale_cutoff = now - 900  # 15 minutes

    with _vessels_lock:
        # Prune stale vessels
        stale_keys = [k for k, v in _vessels.items() if v.get("_updated", 0) < stale_cutoff]
        for k in stale_keys:
            del _vessels[k]

        result = []
        for mmsi, v in _vessels.items():
            v_type = v.get("type", "unknown")
            # Skip vessels without valid position
            if not v.get("lat") or not v.get("lng"):
                continue

            result.append(
                {
                    "mmsi": mmsi,
                    "name": v.get("name", "UNKNOWN"),
                    "type": v_type,
                    "lat": round(v.get("lat", 0), 5),
                    "lng": round(v.get("lng", 0), 5),
                    "heading": v.get("heading", 0),
                    "sog": round(v.get("sog", 0), 1),
                    "cog": round(v.get("cog", 0), 1),
                    "callsign": v.get("callsign", ""),
                    "destination": v.get("destination", "") or "UNKNOWN",
                    "imo": v.get("imo", 0),
                    "country": get_country_from_mmsi(mmsi),
                    "length": v.get("length", 0),
                    "beam": v.get("beam", 0),
                    "draught": v.get("draught", 0),
                    "eta": v.get("eta", ""),
                    "ais_class": v.get("ais_class", "A"),
                    "status": v.get("status", ""),
                }
            )
        ais_vessels_active.set(len(result))
        return result


def _ais_stream_loop():
    """Main loop: spawn node proxy and process messages from stdout."""
    import os
    import subprocess

    global _ws_process
    proxy_script = os.path.join(os.path.dirname(os.path.dirname(__file__)), "ais_proxy.js")
    backoff = 1  # Exponential backoff starting at 1 second

    while _ws_running:
        try:
            logger.info("Starting Node.js AIS Stream Proxy...")
            # start_new_session: 자식을 별도 프로세스 그룹으로 → 종료 시 그룹째 kill 가능.
            # 핸들을 모듈 전역에 저장해 stop_ais_stream() 에서 확실히 죽인다
            # (안 그러면 dev 재시작마다 고아 프록시가 쌓여 같은 키로 동시 연결 → 429).
            process = subprocess.Popen(
                [
                    "node",
                    proxy_script,
                    "",
                    AIS_BOUNDING_BOX,
                    AIS_WS_URL,
                ],  # 키는 env 로 — 인자는 ps 에 보인다(공유 서버)
                env={**os.environ, "AIS_API_KEY": API_KEY},
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                bufsize=1,
                start_new_session=True,
            )
            _ws_process = process

            # Drain stderr in a background thread to prevent deadlock
            import threading

            def _drain_stderr(process=process):
                for errline in iter(process.stderr.readline, ""):
                    errline = errline.strip()
                    if errline:
                        logger.warning(f"AIS proxy stderr: {errline}")

            threading.Thread(target=_drain_stderr, daemon=True).start()

            logger.info("AIS Stream proxy started — receiving vessel data")

            msg_count = 0
            for raw_msg in iter(process.stdout.readline, ""):
                if not _ws_running:
                    process.terminate()
                    break

                raw_msg = raw_msg.strip()
                if not raw_msg:
                    continue

                capture_message(raw_msg)

                try:
                    data = json.loads(raw_msg)
                except json.JSONDecodeError:
                    continue

                if "error" in data:
                    logger.error(f"AIS Stream error: {data['error']}")
                    continue

                msg_type = data.get("MessageType", "")
                metadata = data.get("MetaData", {})
                message = data.get("Message", {})

                mmsi = metadata.get("MMSI", 0)
                if not mmsi:
                    continue

                with _vessels_lock:
                    if mmsi not in _vessels:
                        _vessels[mmsi] = {"_updated": time.time()}
                    vessel = _vessels[mmsi]

                # Update position from PositionReport or StandardClassBPositionReport
                if msg_type in ("PositionReport", "StandardClassBPositionReport"):
                    report = message.get(msg_type, {})
                    lat = report.get("Latitude", metadata.get("latitude", 0))
                    lng = report.get("Longitude", metadata.get("longitude", 0))

                    # Skip invalid positions
                    if lat == 0 and lng == 0:
                        continue
                    if abs(lat) > 90 or abs(lng) > 180:
                        continue

                    with _vessels_lock:
                        vessel["lat"] = lat
                        vessel["lng"] = lng
                        vessel["sog"] = report.get("Sog", 0)
                        vessel["cog"] = report.get("Cog", 0)
                        heading = report.get("TrueHeading", 511)
                        vessel["heading"] = heading if heading != 511 else report.get("Cog", 0)
                        vessel["_updated"] = time.time()
                        vessel["ais_class"] = "B" if msg_type == "StandardClassBPositionReport" else "A"
                        # Navigation status (Class A only)
                        if msg_type == "PositionReport":
                            nav_status = report.get("NavigationalStatus", 15)
                            vessel["status"] = _NAV_STATUS_MAP.get(nav_status, "")
                        # Use metadata name if we don't have one yet
                        if not vessel.get("name") or vessel["name"] == "UNKNOWN":
                            vessel["name"] = metadata.get("ShipName", "UNKNOWN").strip() or "UNKNOWN"

                    # --- Record position to history writer for DB persistence ---
                    try:
                        sog_val = report.get("Sog", 0) or 0
                        heading_val = vessel.get("heading", 0) or 0
                        ship_type = vessel.get("type", "unknown") or "unknown"
                        ship_name = vessel.get("name", "UNKNOWN") or "UNKNOWN"
                        history_writer.record_position(
                            mmsi=mmsi,
                            lat=lat,
                            lng=lng,
                            sog=sog_val,
                            heading=heading_val,
                            ship_type=ship_type,
                            ship_name=ship_name,
                        )
                    except Exception as e:
                        # DB 기록 실패해도 실시간 기능은 계속 동작
                        logger.warning(f"History record failed for MMSI {mmsi}: {e}")

                    ais_messages_total.labels(message_type="position").inc()

                    # --- Anomaly: SOG not available (AIS 10-bit max = 102.3) ---
                    sog = report.get("Sog", 0)
                    v_name = vessel.get("name", "UNKNOWN")
                    v_type = vessel.get("type", "unknown")
                    if sog and abs(sog - 102.3) < 0.1:
                        _maybe_alert(
                            "signal_lost",
                            mmsi,
                            {
                                "name": v_name,
                                "lat": lat,
                                "lng": lng,
                                "sog": round(sog, 1),
                                "vessel_type": v_type,
                                "country": get_country_from_mmsi(mmsi),
                                "message": f"{vessel_type_ko(v_type)} · 속도 값을 보내지 않음(102.3 kt = 미측정)",
                                "severity": "medium",
                            },
                        )
                    # --- Anomaly: Speeding vessel ---
                    elif sog and ((sog > 25 and v_type in ("cargo", "tanker", "military_vessel")) or sog > 35):
                        _maybe_alert(
                            "speeding",
                            mmsi,
                            {
                                "name": v_name,
                                "lat": lat,
                                "lng": lng,
                                "sog": round(sog, 1),
                                "vessel_type": v_type,
                                "country": get_country_from_mmsi(mmsi),
                                "message": f"{vessel_type_ko(v_type)} · {sog:.1f} kt",
                                "severity": "high" if sog > 35 else "medium",
                            },
                        )

                # Update static data from ShipStaticData
                elif msg_type == "ShipStaticData":
                    static = message.get("ShipStaticData", {})
                    ais_type = static.get("Type", 0)

                    new_dest = (static.get("Destination", "") or "").strip().replace("@", "")
                    v_name_static = (static.get("Name", "") or metadata.get("ShipName", "UNKNOWN")).strip() or "UNKNOWN"

                    # Parse vessel dimensions (A+B=length, C+D=beam)
                    dimension = static.get("Dimension", {})
                    dim_a = dimension.get("A", 0) or 0
                    dim_b = dimension.get("B", 0) or 0
                    dim_c = dimension.get("C", 0) or 0
                    dim_d = dimension.get("D", 0) or 0
                    length = dim_a + dim_b
                    beam = dim_c + dim_d
                    draught = static.get("MaximumStaticDraught", 0) or 0

                    # Parse ETA
                    eta_raw = static.get("Eta", {})
                    eta_str = ""
                    if eta_raw:
                        eta_month = eta_raw.get("Month", 0) or 0
                        eta_day = eta_raw.get("Day", 0) or 0
                        eta_hour = eta_raw.get("Hour", 24)
                        eta_minute = eta_raw.get("Minute", 60)
                        if 1 <= eta_month <= 12 and 1 <= eta_day <= 31:
                            eta_str = f"{eta_month:02d}-{eta_day:02d}"
                            if eta_hour < 24 and eta_minute < 60:
                                eta_str += f" {eta_hour:02d}:{eta_minute:02d}"

                    with _vessels_lock:
                        old_dest = vessel.get("destination", "")
                        vessel["name"] = v_name_static
                        vessel["callsign"] = (static.get("CallSign", "") or "").strip()
                        vessel["imo"] = static.get("ImoNumber", 0)
                        vessel["destination"] = new_dest
                        vessel["ais_type_code"] = ais_type
                        vessel["type"] = classify_vessel(ais_type, mmsi)
                        vessel["_updated"] = time.time()
                        if length > 0:
                            vessel["length"] = length
                        if beam > 0:
                            vessel["beam"] = beam
                        if draught > 0:
                            vessel["draught"] = round(draught / 10, 1)
                        if eta_str:
                            vessel["eta"] = eta_str
                        cur_lat = vessel.get("lat")
                        cur_lng = vessel.get("lng")

                    ais_messages_total.labels(message_type="static_data").inc()

                    # Backfill unknown ship_type in DB for this MMSI
                    classified_type = vessel.get("type", "unknown")
                    if classified_type and classified_type not in ("unknown", "other"):
                        history_writer.update_ship_type(mmsi, classified_type)

                    # --- Anomaly: Destination change ---
                    if (
                        old_dest
                        and new_dest
                        and old_dest != new_dest
                        and old_dest not in ("UNKNOWN", "@", "")
                        and new_dest not in ("UNKNOWN", "@", "")
                    ):
                        _maybe_alert(
                            "dest_change",
                            mmsi,
                            {
                                "name": v_name_static,
                                "lat": cur_lat,
                                "lng": cur_lng,
                                "old_destination": old_dest,
                                "new_destination": new_dest,
                                "vessel_type": classify_vessel(ais_type, mmsi),
                                "country": get_country_from_mmsi(mmsi),
                                "message": f"{old_dest} → {new_dest}",
                                "severity": "medium",
                            },
                        )

                msg_count += 1
                if msg_count % 5000 == 0:
                    with _vessels_lock:
                        # Inline pruning: remove vessels not updated in 15 minutes
                        prune_cutoff = time.time() - 900
                        stale = [k for k, v in _vessels.items() if v.get("_updated", 0) < prune_cutoff]
                        for k in stale:
                            v = _vessels[k]
                            v_type = v.get("type", "unknown")
                            lat = v.get("lat")
                            lng = v.get("lng")
                            # Hand off to dark-ship tracking before deleting — otherwise
                            # vessels never survive long enough for check_signal_loss()'s
                            # 30-min threshold to see them (prune fires at 15 min).
                            if (
                                v_type in _DARK_ELIGIBLE_TYPES
                                and k not in _dark_vessels
                                and lat is not None
                                and lng is not None
                            ):
                                _dark_vessels[k] = _dark_entry(k, v, lat, lng, v_type, v.get("_updated", prune_cutoff))
                            del _vessels[k]
                        count = len(_vessels)
                    if stale:
                        logger.info(f"AIS pruned {len(stale)} stale vessels")
                    logger.info(f"AIS Stream: processed {msg_count} messages, tracking {count} vessels")
                    _save_cache()  # Auto-save every 5000 messages (~60 seconds)

        except Exception as e:
            logger.error(f"AIS proxy connection error: {e}")
            if _ws_running:
                logger.info(f"Restarting AIS proxy in {backoff}s (exponential backoff)...")
                # Interruptible wait — wakes immediately when stop_ais_stream() fires.
                _ws_stop_event.wait(backoff)
                backoff = min(backoff * 2, 60)  # Double up to 60s max
            continue
        # Reset backoff on successful connection (got at least some messages)
        backoff = 1


def _run_ais_loop():
    """Thread target: run the AIS loop."""
    try:
        _ais_stream_loop()
    except Exception as e:
        logger.error(f"AIS Stream thread crashed: {e}")
    finally:
        close_journal()


def start_ais_stream():
    """Start the AIS WebSocket stream in a background thread."""
    global _ws_thread, _ws_running
    if AIS_DISABLED:
        # DISABLE_AIS=1: 프록시를 안 띄운다. throttle 된 키를 안 건드려 쿨다운을
        # 방해하지 않고, 피드는 DB fallback(라이브 0척 → 스냅샷)으로 degrade 된다.
        logger.warning("AIS Stream DISABLED (DISABLE_AIS=1) — DB fallback 으로만 동작")
        return
    if _ws_thread and _ws_thread.is_alive():
        logger.info("AIS Stream already running")
        return

    # Load cached vessel data from disk
    _load_cache()

    _ws_running = True
    _ws_stop_event.clear()
    _ws_thread = threading.Thread(target=_run_ais_loop, daemon=True, name="ais-stream")
    _ws_thread.start()
    logger.info("AIS Stream background thread started")


def stop_ais_stream():
    """Stop the AIS WebSocket stream and save cache."""
    global _ws_running, _ws_process
    _ws_running = False
    _ws_stop_event.set()  # wake the reconnect loop out of its backoff wait

    # node 프록시 자식을 그룹째 종료. 안 죽이면 --reload/재시작마다 고아가 쌓여
    # 같은 키로 동시 연결이 누적되고 aisstream 이 429 로 거부한다.
    proc = _ws_process
    _ws_process = None
    if proc and proc.poll() is None:
        import os
        import signal

        try:
            os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
            try:
                proc.wait(timeout=5)
            except Exception:
                os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
        except (ProcessLookupError, PermissionError):
            proc.terminate()  # 그룹 kill 실패 시 단일 프로세스라도 종료
        logger.info("AIS proxy process terminated")

    _save_cache()  # Save on shutdown
    logger.info("AIS Stream stopping...")
