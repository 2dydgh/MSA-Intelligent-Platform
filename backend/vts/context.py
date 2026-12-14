"""두 배의 맥락 — 충돌 경보가 진짜 위험인지 정상 작업인지 가를 단서(순수 계산). 에이전트 도구 pair_context 가 쓴다."""

from backend.analyst.types import Point
from backend.services.collision_analyzer import _haversine_nm

from .anchorages import in_anchorage
from .frames import _bearing

WINDOW_S = 600  # 기동은 최근 10분
TREND_S = 300  # 거리 추이는 최근 5분


def _maneuver(pts: list[Point]) -> dict:
    p = [x for x in pts if x[0] >= pts[-1][0] - WINDOW_S]
    if len(p) < 4:
        return {"turn_deg": None, "speed_change_kn": None}
    h0, h1 = _bearing(*p[0][1:3], *p[1][1:3]), _bearing(*p[-2][1:3], *p[-1][1:3])
    return {"turn_deg": round(abs((h1 - h0 + 180) % 360 - 180), 1), "speed_change_kn": round(p[-1][3] - p[0][3], 1)}


def _at(pts: list[Point], t: float) -> Point:
    return min(pts, key=lambda x: abs(x[0] - t))


def pair_context(track_a: list[Point], track_b: list[Point], kind_a: str, kind_b: str, cells: set) -> dict:
    if not track_a or not track_b:
        return {"error": "두 배 중 하나의 최근 항적이 없음"}
    t = min(track_a[-1][0], track_b[-1][0])
    d_now = _haversine_nm(*_at(track_a, t)[1:3], *_at(track_b, t)[1:3])
    d_then = _haversine_nm(*_at(track_a, t - TREND_S)[1:3], *_at(track_b, t - TREND_S)[1:3])
    lat, lon = (track_a[-1][1] + track_b[-1][1]) / 2, (track_a[-1][2] + track_b[-1][2]) / 2
    return {
        "kinds": [kind_a, kind_b],
        "distance_nm": round(d_now, 3),
        "distance_5min_ago_nm": round(d_then, 3),
        "distance_trend": "줄어듦" if d_now < d_then - 0.01 else "늘어남" if d_now > d_then + 0.01 else "그대로",
        "maneuver_a": _maneuver(track_a),
        "maneuver_b": _maneuver(track_b),
        "tug_involved": "tug" in (kind_a, kind_b),
        "in_anchorage": in_anchorage(cells, lat, lon),
    }
