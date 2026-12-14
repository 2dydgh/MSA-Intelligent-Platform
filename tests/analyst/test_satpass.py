"""위성 통과 근사 — backend/analyst/satpass.py (고정 궤도 요소, 네트워크 없음)"""

from datetime import UTC, datetime

from backend.analyst.satpass import kind_of, passes

T0 = datetime(2026, 6, 15, tzinfo=UTC)
_BASE = {
    "ECCENTRICITY": 0.0001,
    "RA_OF_ASC_NODE": 100.0,
    "ARG_OF_PERICENTER": 90.0,
    "MEAN_ANOMALY": 0.0,
    "BSTAR": 0.0,
    "EPOCH": "2026-06-15T00:00:00",
}
SSO = {**_BASE, "id": 1, "name": "TEST-SAR", "sat_type": "SAR Imaging", "MEAN_MOTION": 14.59, "INCLINATION": 98.18}
LOW = {
    **_BASE,
    "id": 2,
    "name": "TEST-LOW",
    "sat_type": "Optical Reconnaissance",
    "MEAN_MOTION": 15.5,
    "INCLINATION": 51.6,
}


def test_kind_of():
    assert (
        kind_of("SAR Imaging") == "SAR"
        and kind_of("Maxar High-Res") == "optical"
        and kind_of("KH-11 Reconnaissance") == "optical"
    )
    assert kind_of("GPS") is None and kind_of("SIGINT / ELINT") is None


def test_sun_synchronous_passes_over_busan_in_a_day():
    ps = passes([SSO], 35.1, 129.0, T0, 24, {"SAR"}, max_ground_km=1500)
    assert ps and [p["t_closest"] for p in ps] == sorted(p["t_closest"] for p in ps)
    assert all(p["ground_km"] <= 1500 and p["name"] == "TEST-SAR" and p["kind"] == "SAR" for p in ps)


def test_low_inclination_never_reaches_high_latitude_and_kind_filter():
    assert passes([LOW], 80.0, 0.0, T0, 24, {"optical"}, max_ground_km=1000) == []
    assert passes([SSO], 35.1, 129.0, T0, 24, {"optical"}, max_ground_km=1500) == []  # 종류가 다름


def test_classified_gp_reads_cache_without_network(monkeypatch):
    from backend.services import satellite_tracker as st

    raw = [
        {"OBJECT_NAME": "ICEYE-X2", "NORAD_CAT_ID": 43800, **{k: SSO[k] for k in SSO if k.isupper()}},
        {"OBJECT_NAME": "SOME DEBRIS", "NORAD_CAT_ID": 1, **{k: SSO[k] for k in SSO if k.isupper()}},
    ]
    monkeypatch.setitem(st._sat_gp_cache, "data", raw)
    monkeypatch.setattr(st, "_fetch_satellites_from_tle_api", lambda: (_ for _ in ()).throw(AssertionError("network")))
    gp = st.classified_gp()
    assert [g["name"] for g in gp] == ["ICEYE-X2"] and gp[0]["sat_type"] and gp[0]["MEAN_MOTION"] == 14.59
