"""정답 — 실제 근접 사건. 두 배 모두 min_sog 노트 이상으로 움직이며 실제 거리 dist_nm 해리 미만.

같은 쌍이 gap_s 안에 다시 붙으면 한 사건. 예인선이 낀 근접·정박지 안 근접은 '정상 작업' 묶음으로 따로(탐지율에 안 넣음).
"""

import math
from collections import defaultdict

from backend.services.collision_analyzer import _haversine_nm

from .anchorages import in_anchorage

CELL = 0.1  # 이웃 찾기 격자(도) — 0.3해리 근접에는 넉넉


def _near_pairs(vs: list[dict], dist_nm: float, min_sog: float):
    grid = defaultdict(list)
    moving = [v for v in vs if v["sog"] >= min_sog]
    for v in moving:
        grid[(math.floor(v["lat"] / CELL), math.floor(v["lng"] / CELL))].append(v)
    for (cx, cy), cell in grid.items():
        others = [o for dx in (-1, 0, 1) for dy in (-1, 0, 1) for o in grid.get((cx + dx, cy + dy), ())]
        for a in cell:
            for b in others:
                if a["mmsi"] < b["mmsi"]:
                    d = _haversine_nm(a["lat"], a["lng"], b["lat"], b["lng"])
                    if d < dist_nm:
                        yield a, b, d


def close_approaches(frame_iter, dist_nm: float = 0.3, min_sog: float = 2.0, gap_s: float = 600) -> list[dict]:
    open_: dict[tuple[str, str], dict] = {}
    done: list[dict] = []
    for t, vs in frame_iter:
        for a, b, d in _near_pairs(vs, dist_nm, min_sog):
            k = (a["mmsi"], b["mmsi"])
            e = open_.get(k)
            if e is not None and t - e["_last"] > gap_s:
                done.append(e)
                e = None
            if e is None:
                e = open_[k] = {
                    "pair": k,
                    "t_cpa": t,
                    "min_nm": d,
                    "lat": (a["lat"] + b["lat"]) / 2,
                    "lon": (a["lng"] + b["lng"]) / 2,
                    "_last": t,
                }
            elif d < e["min_nm"]:
                e.update(t_cpa=t, min_nm=d, lat=(a["lat"] + b["lat"]) / 2, lon=(a["lng"] + b["lng"]) / 2)
            e["_last"] = t
    done.extend(open_.values())
    for e in done:
        e.pop("_last", None)
    return sorted(done, key=lambda e: e["t_cpa"])


def split_normal(events: list[dict], kinds: dict[str, str], cells: set) -> tuple[list[dict], list[dict]]:
    real, normal = [], []
    for e in events:
        tug = any(kinds.get(m) == "tug" for m in e["pair"])
        (normal if tug or in_anchorage(cells, e["lat"], e["lon"]) else real).append(e)
    return real, normal
