"""위성 통과 근사 — 위성 직하점이 지점에서 max_ground_km 안을 지나는 시각(통과마다 최근접 한 번).

촬영 가능 여부(관측 폭·입사각·태스킹)가 아니라 '머리 위를 지나는가'의 근사다 — 결과에도 그렇게 적는다.
전파는 satellite_tracker 와 같은 방식(sgp4 WGS72, OMM 요소 → Satrec, GMST 로 경도).
"""

import math
from datetime import datetime, timedelta

from sgp4.api import WGS72, Satrec, jday

from backend.services.satellite_tracker import _gmst

from .identity import haversine_km

_SAR = ("SAR",)
_OPTICAL = (
    "Imaging",
    "Optical",
    "High-Res",
    "Keyhole",
    "KH-11",
    "Reconnaissance",
    "Mapping",
    "PlanetScope",
    "Video",
    "Medium-Res",
)
NOTE = "직하점 통과 근사 — 촬영 가능 여부(관측 폭·입사각·촬영 요청)는 고려하지 않음"


def kind_of(sat_type: str) -> str | None:
    if any(k in sat_type for k in _SAR):
        return "SAR"
    if any(k in sat_type for k in _OPTICAL):
        return "optical"
    return None


def _satrec(g: dict) -> Satrec:
    ep = datetime.strptime(g["EPOCH"][:19], "%Y-%m-%dT%H:%M:%S")  # noqa: DTZ007 — UTC 성분만 jday 에 넘긴다
    ejd, efr = jday(ep.year, ep.month, ep.day, ep.hour, ep.minute, ep.second)
    s = Satrec()
    s.sgp4init(
        WGS72,
        "i",
        int(g.get("id") or 0),
        (ejd + efr) - 2433281.5,
        g.get("BSTAR") or 0.0,
        0.0,
        0.0,
        g["ECCENTRICITY"],
        math.radians(g["ARG_OF_PERICENTER"]),
        math.radians(g["INCLINATION"]),
        math.radians(g["MEAN_ANOMALY"]),
        g["MEAN_MOTION"] * 2 * math.pi / 1440.0,
        math.radians(g["RA_OF_ASC_NODE"]),
    )
    return s


def _subpoint(s: Satrec, t: datetime) -> tuple[float, float] | None:
    jd, fr = jday(t.year, t.month, t.day, t.hour, t.minute, t.second + t.microsecond / 1e6)
    e, r, _ = s.sgp4(jd, fr)
    if e:
        return None
    x, y, z = r
    lon = math.degrees(math.atan2(y, x) - _gmst(jd + fr))
    return math.degrees(math.atan2(z, math.hypot(x, y))), (lon + 180) % 360 - 180


def passes(
    gps: list[dict],
    lat: float,
    lon: float,
    start: datetime,
    hours: float,
    kinds: set[str],
    max_ground_km: float = 500,
    step_s: int = 30,
) -> list[dict]:
    out = []
    n = int(hours * 3600 / step_s) + 1
    for g in gps:
        kind = kind_of(g.get("sat_type", ""))
        if kind not in kinds:
            continue
        try:
            s = _satrec(g)
        except (KeyError, TypeError, ValueError):
            continue
        d = []
        for i in range(n):
            t = start + timedelta(seconds=i * step_s)
            p = _subpoint(s, t)
            d.append((t, haversine_km(lat, lon, *p) if p else math.inf))
        for i in range(1, n - 1):  # 지역 최소 = 한 번의 통과
            t, km = d[i]
            if km <= max_ground_km and km <= d[i - 1][1] and km < d[i + 1][1]:
                out.append(
                    {
                        "name": g.get("name"),
                        "sat_type": g.get("sat_type"),
                        "kind": kind,
                        "t_closest": t.isoformat(),
                        "ground_km": round(km),
                    }
                )
    return sorted(out, key=lambda p: p["t_closest"])
