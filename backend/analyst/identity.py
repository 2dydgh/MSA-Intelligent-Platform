"""선박 신원 검사 — 결정적 규칙(LLM 없음). 결과는 '의심 지표'이지 판정이 아니다.

- MMSI 국가 코드(MID): 선박국 MMSI 는 9자리, 첫 자리 2–7(ITU-R M.585).
- IMO 번호: 7자리, 앞 6자리에 7·6·5·4·3·2 를 곱한 합의 끝자리가 마지막 자리.
- 크기–선종: 실시간 정적 정보(길이 A+B, 폭 C+D)가 선종과 어울리는지. 0 이면 판정 안 함.
- 불가능한 이동: 연속한 두 점 사이 필요 속력이 max_kn 넘음(위장·MMSI 중복 의심).
"""

import itertools
import math

from backend.services.ais_stream import MID_COUNTRY

from .types import Point

# 선종별 길이 범위(m). ponytail: 대략적인 상식 범위 — 연안 소형 유조선·화물선도 30 m 는 넘는다. 실측 분포로 바꾸려면 이력 대신 실시간 정적 정보를 모아야 한다
_LENGTH_M = {
    "cargo": (30, 450),
    "tanker": (30, 460),
    "passenger": (8, 400),
    "fishing": (5, 130),
    "tug": (8, 70),
    "yacht": (4, 180),
    "military_vessel": (5, 350),
}


def mid_country(mmsi: int) -> str | None:
    s = str(mmsi)
    if len(s) != 9 or s[0] not in "234567":
        return None
    return MID_COUNTRY.get(int(s[:3]))


def imo_valid(imo: int) -> bool:
    s = str(imo)
    if len(s) != 7 or s.startswith("0"):
        return False
    return sum(int(d) * w for d, w in zip(s[:6], range(7, 1, -1))) % 10 == int(s[6])


def size_plausible(ship_type: str, length_m: float, beam_m: float) -> tuple[bool, str]:
    if not length_m:
        return True, ""
    lo, hi = _LENGTH_M.get(ship_type, (0, 500))
    if not lo <= length_m <= hi:
        return False, f"{ship_type} 길이 {length_m:g} m (보통 {lo}–{hi} m)"
    if beam_m and not 2 <= length_m / beam_m <= 12:
        return False, f"길이/폭 {length_m / beam_m:.1f} (보통 2–12)"
    return True, ""


def haversine_km(a_lat, a_lon, b_lat, b_lon) -> float:
    p1, p2 = math.radians(a_lat), math.radians(b_lat)
    h = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(b_lon - a_lon) / 2) ** 2
    return 2 * 6371.0 * math.asin(math.sqrt(h))


def impossible_moves(points: list[Point], max_kn: float = 50) -> list[dict]:
    out = []
    for (t0, la0, lo0, _), (t1, la1, lo1, _) in itertools.pairwise(points):
        km = haversine_km(la0, lo0, la1, lo1)
        kn = km / 1.852 / max((t1 - t0) / 3600, 1e-6)
        if kn > max_kn and km > 1.0:  # 1 km 안의 튐은 GPS 잡음으로 본다
            out.append({"t0": t0, "t1": t1, "dist_km": round(km, 2), "required_kn": round(kn, 1)})
    return out


def check_identity(vessel: dict | None, points: list[Point]) -> dict:
    flags, checked = [], []
    mmsi = vessel.get("mmsi") if vessel else None
    if vessel:
        checked += ["mid", "imo", "size_type"]
        if mid_country(mmsi) is None:
            flags.append({"code": "mid", "detail": f"MMSI {mmsi} 는 선박국 형식(9자리, 2–7 시작)이 아님"})
        if vessel.get("imo") and not imo_valid(vessel["imo"]):
            flags.append({"code": "imo_checksum", "detail": f"IMO {vessel['imo']} 검증 숫자 불일치"})
        ok, why = size_plausible(vessel.get("type", "unknown"), vessel.get("length") or 0, vessel.get("beam") or 0)
        if not ok:
            flags.append({"code": "size_type", "detail": why})
    if points:
        checked.append("impossible_move")
        for m in impossible_moves(points):
            flags.append(
                {
                    "code": "impossible_move",
                    "detail": f"{m['dist_km']} km 를 필요 속력 {m['required_kn']} 노트로 이동",
                    **m,
                }
            )
    return {"mmsi": mmsi, "flags": flags, "checked": checked}
