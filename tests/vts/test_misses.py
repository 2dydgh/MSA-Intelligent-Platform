"""놓친 근접의 이유 — 규칙의 어느 단계에서 떨어졌나 (backend/vts/misses.py)"""
from backend.vts.alarms import Rule
from backend.vts.misses import stage

V = 10 * 0.514444 / 111320


def ship(m, lat, cog, sog=10.0, lng=129.05):
    return {"mmsi": m, "lat": lat, "lng": lng, "sog": sog, "cog": cog, "type": "cargo", "ais_class": "A"}


def test_stage_order():
    a, b = ship("1", 35.0, 0.0), ship("2", 35.0 + V * 480, 180.0)           # 8분 뒤 정면으로 만남
    assert stage(a, None, Rule()) == "보고 공백"
    assert stage(a, {**b, "sog": 1.0}, Rule()) == "2노트 미만"
    assert stage(a, {**b, "cog": 0.0}, Rule()) == "접근 아님(멀어지거나 비껴감)"
    assert stage(a, b, Rule(tcpa_max=3.0)) == "TCPA 상한 넘음"
    assert stage(a, b, Rule()) == "경보 조건 충족"
    side = {**b, "lng": 129.05 + 0.006}                                       # 옆으로 약 0.3해리 — 정면 기준 0.5 안, 배율 0.4면 0.2 밖
    assert stage(a, side, Rule(k=0.4)) == "DCPA 기준 넘음(배율 때문)"
    assert stage(a, side, Rule()) == "경보 조건 충족"
    far = {**b, "lng": 129.05 + 0.04}
    assert stage(a, far, Rule()) in ("DCPA 기준 넘음", "접근 아님(멀어지거나 비껴감)", "멀리서 DCPA 큼")
