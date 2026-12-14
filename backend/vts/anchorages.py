"""정박지 군집 — 코드에 정박지 자료가 없어 6주 이력에서 뽑는다(데이터로 만든 근사, 보고에 밝힘).

칸(cell_deg 격자)에 한 배가 max_kn 미만으로 min_hours 이상 이어서 머물면 그 배를 그 칸에 센다.
서로 다른 배가 min_ships 척 이상이면 정박지 칸.
"""

import json
import math
from collections import defaultdict
from pathlib import Path

from backend.analyst.types import Point


def _cell(lat: float, lon: float, cell_deg: float) -> tuple[int, int]:
    return math.floor(lat / cell_deg), math.floor(lon / cell_deg)


def anchorages(
    tracks: dict[str, list[Point]],
    max_kn: float = 0.5,
    min_hours: float = 2.0,
    cell_deg: float = 0.01,
    min_ships: int = 5,
) -> set[tuple[int, int]]:
    ships: dict[tuple[int, int], set[str]] = defaultdict(set)
    for mmsi, pts in tracks.items():
        run_cell, run_t0, last_t = None, None, None
        for t, la, lo, kn in list(pts) + [(None, None, None, None)]:  # 끝 표지로 마지막 구간도 닫는다
            c = _cell(la, lo, cell_deg) if t is not None and kn < max_kn else None
            if c != run_cell:
                if run_cell is not None and last_t - run_t0 >= min_hours * 3600:
                    ships[run_cell].add(mmsi)
                run_cell, run_t0 = c, t
            last_t = t if t is not None else last_t
    return {c for c, s in ships.items() if len(s) >= min_ships}


def in_anchorage(cells: set, lat: float, lon: float, cell_deg: float = 0.01) -> bool:
    return _cell(lat, lon, cell_deg) in cells


def save(cells: set, path) -> None:
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    Path(path).write_text(json.dumps(sorted(cells)))


def load(path) -> set[tuple[int, int]]:
    return {tuple(c) for c in json.loads(Path(path).read_text())}
