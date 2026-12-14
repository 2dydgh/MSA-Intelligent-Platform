"""지명 → 좌표(한국 연안 해역 표 + 항구 목록), 중심·반경 → 해역 사각형.

기존 어시스턴트가 프롬프트에 박아 두던 도시 좌표를 대신한다 — 모르는 지명은 None(지어내지 않음).
"""

import math

from backend.services.port_search import search_ports

from .types import Area

# 이름 → (위도, 경도, 기본 반경 km). 분석 범위 한 변 100 km 를 넘지 않게 반경 ≤ 50
_SEAS = {
    "부산": (35.05, 129.10, 20),
    "인천": (37.40, 126.45, 20),
    "울산": (35.45, 129.45, 20),
    "여수": (34.65, 127.80, 20),
    "광양": (34.85, 127.75, 15),
    "목포": (34.75, 126.30, 20),
    "평택": (36.95, 126.75, 15),
    "포항": (36.05, 129.45, 20),
    "대한해협": (34.50, 129.00, 50),
    "제주 남쪽": (33.00, 126.50, 40),
    "제주": (33.30, 126.50, 40),
    "busan": (35.05, 129.10, 20),
    "incheon": (37.40, 126.45, 20),
    # 실시간 감시 해역(아시아) — live_watch.LIVE_AREAS
    "도쿄만": (35.45, 139.85, 30),
    "상하이": (30.75, 122.10, 40),
    "대만해협": (24.50, 119.50, 50),
    "싱가포르 해협": (1.22, 103.85, 30),
}
_SUFFIX = ("앞바다", "근해", "주변", "근처", "해역", "인근", "부근", "항", "외항")
PORT_RADIUS_KM = 15


def _norm(name: str) -> str:
    s = name.strip().lower()
    for suf in _SUFFIX:
        s = s.removesuffix(suf).strip()
    return s


def resolve_place(name: str) -> dict | None:
    key = _norm(name)
    if not key:
        return None
    for k in sorted(_SEAS, key=len, reverse=True):  # '제주 남쪽' 을 '제주' 보다 먼저
        if k.lower() == key:
            lat, lon, r = _SEAS[k]
            return {"name": k, "lat": lat, "lon": lon, "radius_km": r, "source": "연안 해역 표"}
    hits = search_ports(key, 1)
    if hits:
        p = hits[0]
        return {"name": p["name"], "lat": p["lat"], "lon": p["lng"], "radius_km": PORT_RADIUS_KM, "source": "항구 목록"}
    return None


def area_around(lat: float, lon: float, radius_km: float) -> Area:
    dlat = radius_km / 111.32
    dlon = radius_km / (111.32 * math.cos(math.radians(lat)))
    return (lat - dlat, lon - dlon, lat + dlat, lon + dlon)
