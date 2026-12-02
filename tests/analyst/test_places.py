"""지명 → 좌표, 중심·반경 → 해역 — backend/analyst/places.py"""
import pytest

from backend.analyst.identity import haversine_km
from backend.analyst.places import area_around, resolve_place


def test_resolve_known_places():
    p = resolve_place("부산 앞바다")
    assert p and abs(p["lat"] - 35.05) < 0.2 and abs(p["lon"] - 129.1) < 0.2 and p["radius_km"] > 0
    assert resolve_place("busan")["lat"] == pytest.approx(35.1, abs=0.1)        # 항구 목록
    assert resolve_place("인천 근처")["lat"] == pytest.approx(37.4, abs=0.2)
    assert resolve_place("아틀란티스") is None


def test_area_around_side_is_twice_radius():
    s, w, n, e = area_around(35.0, 129.0, 10)
    assert haversine_km(s, w, n, w) == pytest.approx(20, rel=0.01)
    assert haversine_km(35.0, w, 35.0, e) == pytest.approx(20, rel=0.01)
