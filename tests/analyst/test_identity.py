"""신원 검사 — backend/analyst/identity.py"""
from backend.analyst.identity import check_identity, imo_valid, impossible_moves, mid_country, size_plausible


def test_imo_checksum():   # 9074729: 9·7+0·6+7·5+4·4+7·3+2·2 = 139 → 끝자리 9
    assert imo_valid(9074729) and not imo_valid(9074728) and not imo_valid(0) and not imo_valid(123)


def test_mid_country():
    assert mid_country(440123456) == "South Korea"
    assert mid_country(12345) is None and mid_country(111123456) is None   # 9자리 아님 · 선박 MID 아님(1xx = SAR 항공기)


def test_size_plausible_flags_tiny_tanker():
    ok, why = size_plausible("tanker", 12, 4)
    assert not ok and why
    assert size_plausible("tanker", 180, 32)[0]
    assert size_plausible("unknown", 0, 0)[0] and size_plausible("cargo", 0, 0)[0]   # 모르면 판정 안 함


def test_impossible_move_between_points():
    pts = [(0, 35.0, 129.0, 10), (600, 35.5, 129.0, 10)]   # 10분에 55.6 km = 30 해리 → 180 노트
    [m] = impossible_moves(pts)
    assert 170 < m["required_kn"] < 190 and m["t0"] == 0 and m["t1"] == 600
    assert impossible_moves([(0, 35.0, 129.0, 10), (600, 35.01, 129.0, 10)]) == []


def test_check_identity_combines_flags():
    v = {"mmsi": 440123456, "imo": 9074728, "type": "tanker", "length": 12, "beam": 4, "country": "South Korea"}
    r = check_identity(v, [])
    assert r["mmsi"] == 440123456 and {f["code"] for f in r["flags"]} == {"imo_checksum", "size_type"}
    assert check_identity(None, [(0, 35.0, 129.0, 10), (600, 35.5, 129.0, 10)])["flags"][0]["code"] == "impossible_move"
