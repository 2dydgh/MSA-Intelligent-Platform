"""정답 — 실제 근접 사건 (backend/vts/truth.py)"""

from backend.vts.truth import close_approaches, split_normal

V = 10 * 0.514444 / 111320  # 10노트 → 위도 도/초
OFF = 0.2 * 1852 / (111320 * 0.8192)  # 경도 0.2해리(위도 35°)


def _pass(sog_b=10.0):
    out = []
    for t in range(0, 601, 30):
        a = {"mmsi": "1", "lat": 35.0 + V * t, "lng": 129.0, "sog": 10.0, "cog": 0.0, "type": "cargo"}
        b = {
            "mmsi": "2",
            "lat": 35.0 + V * 600 - V * t,
            "lng": 129.0 + OFF,
            "sog": sog_b,
            "cog": 180.0,
            "type": "cargo",
        }
        out.append((float(t), [a, b]))
    return out


def test_two_ships_passing_0_2nm_is_one_event():
    evs = close_approaches(iter(_pass()))
    assert len(evs) == 1
    e = evs[0]
    assert e["pair"] == ("1", "2") and e["t_cpa"] == 300.0 and abs(e["min_nm"] - 0.2) < 0.01


def test_slow_ship_excluded():
    assert close_approaches(iter(_pass(sog_b=1.0))) == []


def test_same_pair_rejoining_within_10min_is_one_event():
    fr = _pass() + [(t + 630.0, vs) for t, vs in _pass()]  # 근접(270~330초)이 다시 900~960초 — 간격 570초
    assert len(close_approaches(iter(fr))) == 1
    fr2 = _pass() + [(t + 1500.0, vs) for t, vs in _pass()]  # 간격 1440초 → 따로
    assert len(close_approaches(iter(fr2))) == 2


def test_tug_or_anchorage_goes_to_normal():
    ev = close_approaches(iter(_pass()))[0]
    real, normal = split_normal([ev], {"1": "tug", "2": "cargo"}, set())
    assert real == [] and normal == [ev]
    from backend.vts.anchorages import _cell

    real, normal = split_normal([ev], {}, {_cell(ev["lat"], ev["lon"], 0.01)})
    assert real == [] and normal == [ev]
    real, normal = split_normal([ev], {}, set())
    assert real == [ev] and normal == []
