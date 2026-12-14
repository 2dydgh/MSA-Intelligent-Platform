"""행동 분석 — AIS 항적에서 끊김·조우·배회·항적 요약. DB 와 LLM 없는 순수 함수(입력: MMSI → 시간순 Point 목록).

기준은 Global Fishing Watch(GFW) 정의를 따른다 — 조우: 500 m 안 · 2 시간 이상 · 2 노트 미만 · 항구 10 km 밖, 같은 쌍이 4 시간 안에
다시 만나면 하나로. 배회: 한 배가 2 노트 미만으로 오래 머묾. 둘 다 '검토가 필요한 지표'이지 불법 환적 판정이 아니다(GFW 도 같은 입장).
"""

import itertools
import math
import statistics
from collections import defaultdict

from .identity import haversine_km
from .types import Point

BIN_S = 600  # 조우 판정 시간 칸 10분 — 칸마다 배별 대표 위치(중앙값)
BRIDGE_BINS = 2  # 조우 구간 안에서 이어 붙일 빈 칸 수(20분)
MAX_SAMPLES = 200  # 항적 요약 점 수 상한
MIN_MOVE_KM = (
    0.5  # 끊긴 사이 이보다 덜 움직였으면 '서 있던 배의 수신 공백' — 끊김 사건에서 뺀다(부산 앞 06-15–18 의 83%)
)
IMPLAUSIBLE_KN = 50  # 끊긴 사이 필요 속력이 이보다 크면 '물리적으로 불가능' 표시
LOITER_BREAK_S = 3600  # 배회 구간 안에서 이보다 긴 기록 공백이면 끊는다(모르는 시간은 머문 것으로 안 셈)


def _near_port(lat, lon, ports, km) -> bool:
    return any(haversine_km(lat, lon, p[0], p[1]) < km for p in ports)


OUTAGE_S = 600  # 해역 전체에 이만큼 기록이 없으면 수집 중단으로 본다(배마다 보통 2분 간격, 수백 척)
OUTAGE_MIN_SHIPS = 5  # 평소 칸마다 이만큼 넘는 배가 기록하는 해역에서만 판단
OUTAGE_FRAC = 0.2  # 칸의 기록 배 수가 평소의 20% 미만이면 수집 중단으로


def feed_outages(
    tracks: dict[str, list[Point]],
    min_s: float = OUTAGE_S,
    min_ships: int = OUTAGE_MIN_SHIPS,
    frac: float = OUTAGE_FRAC,
) -> list[tuple[float, float]]:
    """수집(수신) 중단 구간 — 10분 칸마다 기록한 배 수가 평소(기록 있는 칸의 중앙값)의 frac 미만인 칸이 이어진 구간.
    '아무도 없음'만 보면 몇 척만 잡히는 부분 중단(06-17 실데이터)을 놓친다. 평소가 min_ships 척 미만인 한산한 해역은 판단하지 않는다."""
    pts = [p[0] for ps in tracks.values() for p in ps]
    if not pts:
        return []
    active = defaultdict(set)
    for m, ps in tracks.items():
        for p in ps:
            active[int(p[0] // BIN_S)].add(m)
    lo, hi = int(min(pts) // BIN_S), int(max(pts) // BIN_S)
    counts = {k: len(active.get(k, ())) for k in range(lo, hi + 1)}
    base = statistics.median([c for c in counts.values() if c]) if any(counts.values()) else 0
    if base < min_ships:
        return []
    out, start = [], None
    for k in range(lo, hi + 2):
        low = k <= hi and counts[k] < frac * base
        if low and start is None:
            start = k
        elif not low and start is not None:
            if (k - start) * BIN_S >= min_s:
                out.append((start * BIN_S, k * BIN_S))
            start = None
    return out


def gaps(
    tracks: dict[str, list[Point]],
    min_gap_min: float = 30,
    outages: list[tuple[float, float]] | None = None,
    min_move_km: float = MIN_MOVE_KM,
) -> list[dict]:
    """AIS 끊김. outages(수집 중단 구간)와 겹치는 끊김은 뺀다 — 배가 끈 게 아니라 기록이 없던 것.
    끊긴 사이 min_move_km 보다 덜 움직인 것도 뺀다 — 정박 중 수신 공백(항구 안 차폐·드문 송신)"""
    out = []
    for mmsi, pts in tracks.items():
        for (t0, la0, lo0, _), (t1, la1, lo1, _) in itertools.pairwise(pts):
            if t1 - t0 < min_gap_min * 60:
                continue
            if outages and any(a < t1 and b > t0 for a, b in outages):
                continue
            km = haversine_km(la0, lo0, la1, lo1)
            if km < min_move_km:
                continue
            kn = km / 1.852 / ((t1 - t0) / 3600)
            out.append(
                {
                    "mmsi": mmsi,
                    "lost_t": t0,
                    "back_t": t1,
                    "gap_min": round((t1 - t0) / 60),
                    "lost_lat": la0,
                    "lost_lon": lo0,
                    "back_lat": la1,
                    "back_lon": lo1,
                    "dist_km": round(km, 2),
                    "required_kn": round(kn, 1),
                    "implausible": kn > IMPLAUSIBLE_KN and km > 1.0,
                }
            )
    return sorted(out, key=lambda g: g["lost_t"])


WITNESS_KM = 10  # 끊긴 자리 이 반경 안에서
WITNESS_MIN = 1  # 다른 배가 이만큼 수신됐으면 '수신되던 자리' — 아니면 수신기가 놓친 공백일 수 있음


def witnessed(g: dict, tracks: dict[str, list[Point]], km: float = WITNESS_KM, min_ships: int = WITNESS_MIN) -> bool:
    """끊긴 동안(lost_t < t < back_t) 잃은 지점 반경 km 안에서 다른 배의 위치가 수신됐는가"""
    n = 0
    for m, pts in tracks.items():
        if m == g["mmsi"]:
            continue
        if any(
            g["lost_t"] < t < g["back_t"] and haversine_km(g["lost_lat"], g["lost_lon"], la, lo) <= km
            for t, la, lo, _ in pts
        ):
            n += 1
            if n >= min_ships:
                return True
    return False


def pad_area(area: tuple, km: float, max_side_km: float) -> tuple:
    """사방 km 넓힌 사각형 — 각 변이 max_side_km 를 넘지 않게 여백을 줄인다(조회 한 변 제한)"""
    s, w, n, e = area
    ns, ew = haversine_km(s, w, n, w), haversine_km((s + n) / 2, w, (s + n) / 2, e)
    pad_ns = max(0.0, min(km, (max_side_km * 0.99 - ns) / 2))
    pad_ew = max(0.0, min(km, (max_side_km * 0.99 - ew) / 2))
    dlat = pad_ns / 111.32
    dlon = pad_ew / (111.32 * math.cos(math.radians((s + n) / 2)))
    return (s - dlat, w - dlon, n + dlat, e + dlon)


def _bins(pts: list[Point]) -> dict[int, tuple]:
    """칸 번호 → (대표 위도, 경도, 속력, 칸 안 첫 시각, 마지막 시각)"""
    by = defaultdict(list)
    for p in pts:
        by[int(p[0] // BIN_S)].append(p)
    return {
        k: (
            statistics.median(p[1] for p in v),
            statistics.median(p[2] for p in v),
            statistics.median(p[3] for p in v),
            v[0][0],
            v[-1][0],
        )
        for k, v in by.items()
    }


def encounters(
    tracks: dict[str, list[Point]],
    ports: list[tuple[float, float]],
    max_dist_m: float = 500,
    min_hours: float = 2,
    max_kn: float = 2,
    port_km: float = 10,
    merge_hours: float = 4,
) -> list[dict]:
    bins = {m: _bins(p) for m, p in tracks.items()}
    slow = defaultdict(list)  # 칸 → [(mmsi, 대표)]  — 느리고 항구 밖인 배만
    for m, bs in bins.items():
        for k, b in bs.items():
            if b[2] < max_kn and not _near_port(b[0], b[1], ports, port_km):
                slow[k].append((m, b))
    active = defaultdict(dict)  # (a, b) → 칸 → 거리 m
    dlat = max_dist_m / 111_320
    for k, vs in slow.items():
        vs.sort(key=lambda x: x[1][0])
        for i, (ma, ba) in enumerate(vs):  # ponytail: 위도로 정렬한 창 안 쌍 비교 — 범위 제한(100 km·7일) 안에서만 쓴다
            for mb, bb in vs[i + 1 :]:
                if bb[0] - ba[0] > dlat:
                    break
                d = haversine_km(ba[0], ba[1], bb[0], bb[1]) * 1000
                if d <= max_dist_m:
                    active[tuple(sorted((ma, mb)))][k] = d
    out = []
    for (a, b), ks in active.items():
        runs, cur = [], []
        for k in sorted(
            ks
        ):  # 칸 2 개까지 빈 것은 잇는다 — 한 배가 칸 하나를 놓쳐 3시간 조우가 1.5시간 둘로 쪼개져 둘 다 버려지던 것
            if cur and k - cur[-1] > BRIDGE_BINS + 1:
                runs.append(cur)
                cur = []
            cur.append(k)
        runs.append(cur)
        spans = []
        for r in runs:
            start = max(bins[a][r[0]][3], bins[b][r[0]][3])
            end = min(bins[a][r[-1]][4], bins[b][r[-1]][4])
            if end - start >= min_hours * 3600:
                spans.append([start, end, r])
        merged = []
        for s in spans:
            if merged and s[0] - merged[-1][1] <= merge_hours * 3600:
                merged[-1][1], merged[-1][2] = s[1], merged[-1][2] + s[2]
            else:
                merged.append(s)
        for start, end, r in merged:
            out.append(
                {
                    "a": a,
                    "b": b,
                    "start_t": start,
                    "end_t": end,
                    "hours": round((end - start) / 3600, 2),
                    "lat": statistics.median(bins[a][k][0] for k in r),
                    "lon": statistics.median(bins[a][k][1] for k in r),
                    "median_dist_m": round(statistics.median(ks[k] for k in r)),
                }
            )
    return sorted(out, key=lambda e: e["start_t"])


def loitering(
    tracks: dict[str, list[Point]],
    ports: list[tuple[float, float]],
    max_kn: float = 2,
    min_hours: float = 2,
    port_km: float = 10,
) -> list[dict]:
    out = []
    for mmsi, pts in tracks.items():
        run: list[Point] = []

        def flush(run, mmsi=mmsi):  # 이번 배의 구간을 그 자리에서 넘긴다
            if run and run[-1][0] - run[0][0] >= min_hours * 3600:
                out.append(
                    {
                        "mmsi": mmsi,
                        "start_t": run[0][0],
                        "end_t": run[-1][0],
                        "hours": round((run[-1][0] - run[0][0]) / 3600, 2),
                        "lat": statistics.median(p[1] for p in run),
                        "lon": statistics.median(p[2] for p in run),
                    }
                )

        for p in pts:
            ok = p[3] < max_kn and not _near_port(p[1], p[2], ports, port_km)
            if ok and run and p[0] - run[-1][0] > LOITER_BREAK_S:
                flush(run)
                run = []
            if ok:
                run.append(p)
            else:
                flush(run)
                run = []
        flush(run)
    return sorted(out, key=lambda e: e["start_t"])


def track_summary(points: list[Point], min_gap_min: float = 30) -> dict:
    if not points:
        return {"n": 0, "points": []}
    dt = [b[0] - a[0] for a, b in itertools.pairwise(points)]
    step = math.ceil(len(points) / MAX_SAMPLES)
    sample = points[::step]
    if sample[-1] != points[-1]:
        sample = sample[:-1] + [points[-1]] if len(sample) >= MAX_SAMPLES else sample + [points[-1]]
    return {
        "n": len(points),
        "start_t": points[0][0],
        "end_t": points[-1][0],
        "dist_km": round(sum(haversine_km(a[1], a[2], b[1], b[2]) for a, b in itertools.pairwise(points)), 2),
        "max_kn": max(p[3] for p in points),
        "gaps": sum(d >= min_gap_min * 60 for d in dt),
        "median_interval_s": statistics.median(dt) if dt else None,
        "points": sample,
    }
