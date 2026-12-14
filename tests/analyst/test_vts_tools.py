"""충돌 조사용 도구 4개 — 쌍 맥락(순수 계산 backend/vts/context.py)·위험 구역·기상(실시간 전용)·항만"""
from datetime import datetime, timedelta, timezone

import pytest

from backend.analyst import tools
from backend.analyst.tools import Ctx, call
from backend.vts.context import pair_context

V = 10 * 0.514444 / 111320   # 10노트 → 위도 도/초


def _straight(lat0, lon0, dlat, kn=10.0, n=21, t0=0):
    return [(t0 + i * 30, lat0 + dlat * i * 30, lon0, kn) for i in range(n)]


def test_pair_context_detects_turn_and_closing():
    a = _straight(35.0, 129.0, V)                                     # 북쪽으로 곧장
    top = 35.0 + V * 1200
    b = [(i * 30, top, 129.001, 10.0) for i in range(10)]                      # 앞 5분: 정지 위치 보고(속력 10)
    b += [(300 + i * 30, top - V * 0.4 * i * 30, 129.001 + 1e-5 * i, 4.0) for i in range(11)]   # 꺾어 남쪽으로·4노트로 감속
    c = pair_context(a, b, "cargo", "cargo", set())
    assert c["distance_trend"] == "줄어듦" and c["tug_involved"] is False and c["in_anchorage"] is False
    assert c["maneuver_a"]["turn_deg"] < 5 and c["maneuver_b"]["speed_change_kn"] < -3


def test_pair_context_flags_tug_and_anchorage():
    a, b = _straight(35.0, 129.0, V), _straight(35.001, 129.0, V)
    from backend.vts.anchorages import _cell
    c = pair_context(a, b, "tug", "cargo", {_cell(a[-1][1], a[-1][2], 0.01)})
    assert c["tug_involved"] is True and c["in_anchorage"] is True and c["kinds"] == ["tug", "cargo"]


def test_pair_context_needs_points():
    assert pair_context([], _straight(35, 129, V), "cargo", "cargo", set())["error"]


@pytest.mark.asyncio
async def test_weather_rejects_past_time():
    r = await call(Ctx(now=datetime.now(timezone.utc) - timedelta(hours=3)), "weather_at", {"lat": 35.0, "lon": 129.1})
    assert r["ok"] is False and "실시간 전용" in r["error"]


@pytest.mark.asyncio
async def test_hazards_near_returns_list():
    r = await call(Ctx(now=datetime.now(timezone.utc)), "hazards_near", {"lat": 34.57, "lon": 126.31, "radius_km": 10})   # 울돌목
    assert r["ok"] and any("울돌목" in h["name"] for h in r["data"]["hazards"])
    r = await call(Ctx(now=datetime.now(timezone.utc)), "hazards_near", {"lat": 30.0, "lon": 140.0})
    assert r["ok"] and r["data"]["hazards"] == []


@pytest.mark.asyncio
async def test_ports_near_sorted_by_distance():
    r = await call(Ctx(now=datetime.now(timezone.utc)), "ports_near", {"lat": 35.08, "lon": 129.06, "radius_km": 30})
    ps = r["data"]["ports"]
    assert r["ok"] and ps and ps == sorted(ps, key=lambda p: p["km"]) and ps[0]["km"] <= 30


def test_tools_registered():
    assert {"pair_context", "hazards_near", "weather_at", "ports_near"} <= set(tools.TOOLS)
    assert tools.TOOLS["weather_at"].live is True


@pytest.mark.asyncio
async def test_weather_at_returns_wave_direction(monkeypatch):
    # 파향이 빠지면 모델이 횡요각 시나리오에 파향을 못 넣어 '북 0°' 로 돈다(2026-12-14 브라우저 확인)
    import httpx

    class R:
        status_code = 200
        def __init__(self, cur): self._c = cur
        def json(self): return {"current": self._c}

    async def fake_get(self, url):
        if "marine" in url:
            assert "wave_direction" in url
            return R({"time": "t", "wave_height": 2.1, "wave_period": 7.1, "wave_direction": 135})
        return R({"wind_speed_10m": 20.6})
    monkeypatch.setattr(httpx.AsyncClient, "get", fake_get)
    r = await call(Ctx(now=datetime.now(timezone.utc)), "weather_at", {"lat": 35.0, "lon": 129.1})
    assert r["ok"] and r["data"]["wave_direction_deg"] == 135
