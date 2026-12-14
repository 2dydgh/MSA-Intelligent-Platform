"""PostGIS 항적 → 30초 간격 프레임(그 시각 떠 있던 배 목록). collision_analyzer 가 받는 vessel dict 모양으로.

미래 누설 금지: 위치는 앞뒤 점 사이 보간(그 시각 실제로 있던 자리), 침로(cog)는 그 시각 이전 마지막 두 점으로만.
"""

import math
from collections.abc import Iterator

import numpy as np

from backend.analyst.types import Point

# 부산 북항·신항 접근 해역 근사 (남, 서, 북, 동) — 공식 VTS 구역 아님. 바꾸면 채점 결과 전부 다시
VTS_BOX = (34.90, 128.70, 35.20, 129.25)
MAX_GAP_S = 360  # 점 간격이 6분 넘는 구간은 위치를 모른다고 본다


def _bearing(la1, lo1, la2, lo2) -> float:
    dy = la2 - la1
    dx = (lo2 - lo1) * math.cos(math.radians((la1 + la2) / 2))
    return math.degrees(math.atan2(dx, dy)) % 360


def frames(
    tracks: dict[str, list[Point]], kinds: dict[str, str], t0: float, t1: float, step_s: int = 30, interp: bool = True
) -> Iterator[tuple[float, list[dict]]]:
    """interp=True: 앞뒤 점 보간(정답 — 실제로 있던 자리). interp=False: 그 시각까지 받은 마지막 보고(경보 — 실시간이 아는 만큼)"""
    ts = np.arange(t0, t1 + 1e-9, step_s)
    per_t: list[list[dict]] = [[] for _ in ts]
    for mmsi, pts in tracks.items():
        if len(pts) < 2:
            continue
        a = np.asarray(pts, float)
        t, la, lo, kn = a[:, 0], a[:, 1], a[:, 2], a[:, 3]
        j = np.searchsorted(t, ts, side="right")  # t[j-1] <= ts < t[j]
        for i, (tt, jj) in enumerate(zip(ts, j)):
            if jj < 2:  # 침로에 과거 두 점이 필요
                continue
            if not interp:
                if tt - t[jj - 1] > MAX_GAP_S:
                    continue
                lat, lng, sog = la[jj - 1], lo[jj - 1], kn[jj - 1]
            elif jj >= len(t):
                if tt != t[-1]:
                    continue
                lat, lng, sog = la[-1], lo[-1], kn[-1]
            else:
                if t[jj] - t[jj - 1] > MAX_GAP_S:
                    continue
                f = (tt - t[jj - 1]) / (t[jj] - t[jj - 1])
                lat, lng = la[jj - 1] + f * (la[jj] - la[jj - 1]), lo[jj - 1] + f * (lo[jj] - lo[jj - 1])
                sog = kn[jj - 1]
            per_t[i].append(
                {
                    "mmsi": mmsi,
                    "lat": float(lat),
                    "lng": float(lng),
                    "sog": float(sog),
                    "cog": _bearing(la[jj - 2], lo[jj - 2], la[jj - 1], lo[jj - 1]),
                    "type": kinds.get(mmsi, "unknown"),
                    "ais_class": "A",
                }
            )
    for tt, vs in zip(ts, per_t):
        yield float(tt), vs


# 북항 안쪽(오륙도 서쪽·북위 35.065° 이북) — 항만 작업선끼리 0.3해리 안 근접이 일상이라 감시하지 않는다(사용자 결정 2026-12-11).
# 하루 시험(6/10)에서 근접의 69%가 여기. 상자 근사, 보고·화면에 '북항 안쪽 제외'로 밝힘
INNER_BASIN = (35.065, 128.98, 35.20, 129.115)


def in_basin(lat: float, lon: float) -> bool:
    s, w, n, e = INNER_BASIN
    return s <= lat <= n and w <= lon <= e


def pair_mid(risk: dict) -> tuple[float, float]:
    a, b = risk["ship_a"], risk["ship_b"]
    return (a["lat"] + b["lat"]) / 2, (a["lng"] + b["lng"]) / 2
