"""최종 리뷰 지적 — 시험 먼저"""

import asyncio
import threading
from datetime import UTC, datetime, timedelta

import pytest

from backend.analyst import agent, analytics, db, tools
from backend.analyst.tools import Ctx, call
from tests.analyst.test_analytics import D_LAT_PER_M, PORTS, SEA, line

T0 = datetime(2026, 6, 16, tzinfo=UTC)
BUSAN = (34.95, 128.95, 35.15, 129.25)


@pytest.mark.asyncio
async def test_slow_db_is_bounded(monkeypatch):  # 리뷰 2
    class SlowPool:
        async def fetch(self, *a, **k):
            await asyncio.sleep(5)

    monkeypatch.setattr(db, "_pool", SlowPool())
    monkeypatch.setattr(db, "QUERY_S", 0.05)
    with pytest.raises(db.HistoryUnavailable):
        await db._fetch("select 1")


@pytest.mark.asyncio
async def test_too_many_rows_is_a_range_error(monkeypatch):  # 리뷰 3
    async def bounds():
        return T0 - timedelta(days=30), T0 + timedelta(days=30)

    async def fetch(sql, *args):
        assert "LIMIT" in sql
        return [
            {"object_id": str(i), "t": 0.0, "lat": 35.0, "lon": 129.0, "v": 1, "ship_type": "cargo"} for i in range(11)
        ]

    monkeypatch.setattr(db, "history_bounds", bounds)
    monkeypatch.setattr(db, "_fetch", fetch)
    monkeypatch.setattr(db, "MAX_ROWS", 10)
    with pytest.raises(db.RangeError, match="범위를 줄이세요"):
        await db.fetch_tracks_typed(BUSAN, T0, T0 + timedelta(hours=1))


@pytest.mark.asyncio
async def test_live_snapshot_is_built_off_the_event_loop(monkeypatch):  # 리뷰 4
    seen = {}

    def fake():
        seen["thread"] = threading.get_ident()
        return []

    monkeypatch.setattr(tools.ais_stream, "get_ais_vessels", fake)
    await call(Ctx(now=T0, gps=[]), "search_ships", {})
    assert seen["thread"] != threading.get_ident()


@pytest.mark.asyncio
async def test_recent_period_after_startup_is_not_out_of_history(monkeypatch):  # 리뷰 5
    async def bounds():
        return T0 - timedelta(days=30), T0 - timedelta(days=1)  # 시작할 때 캐시한 최대

    async def fetch(sql, *args):
        return [{"object_id": "1", "t": 1.0, "lat": 35.0, "lon": 129.0, "v": 1, "ship_type": "cargo"}]

    monkeypatch.setattr(db, "history_bounds", bounds)
    monkeypatch.setattr(db, "_fetch", fetch)
    tr, _ = await db.fetch_tracks_typed(BUSAN, T0, T0 + timedelta(hours=1))
    assert tr


@pytest.mark.asyncio
async def test_area_without_reception_is_not_no_events(monkeypatch):  # 리뷰 6
    async def bounds():
        return T0 - timedelta(days=30), T0 + timedelta(days=30)

    async def fetch(sql, *args):
        return [] if "ST_MakeEnvelope" in sql else [{"?column?": 1}]  # 해역엔 없고 기간엔 있음

    monkeypatch.setattr(db, "history_bounds", bounds)
    monkeypatch.setattr(db, "_fetch", fetch)
    with pytest.raises(db.OutOfHistory, match="수신 범위 밖"):
        await db.fetch_tracks_typed(BUSAN, T0, T0 + timedelta(hours=1))


def test_mark_does_not_hit_inside_longer_number():  # 리뷰 7
    assert agent._mark("12시간 중 2시간", ["2시간"]) == "12시간 중 2시간(근거 없음)"


def test_encounter_survives_one_missing_bin():  # 리뷰 8
    lat, lon = SEA
    a = line(0, 180, lat, lon, kn=1.0)
    b = [
        p for p in line(0, 180, lat + 300 * D_LAT_PER_M, lon, kn=1.0) if not 90 * 60 <= p[0] < 100 * 60
    ]  # 10분 칸 하나 비움
    [e] = analytics.encounters({"A": a, "B": b}, PORTS)
    assert e["hours"] >= 2.9


@pytest.mark.asyncio
async def test_total_time_is_a_hard_cap(monkeypatch):  # 리뷰 9
    async def slow(msgs, tools_):
        await asyncio.sleep(5)

    monkeypatch.setattr(agent, "TOTAL_S", 0.1)
    r = await agent.run("q", [], {}, ctx=Ctx(now=T0, vessels=[], gps=[]), llm=slow)
    assert "시간 한도" in r["text"] and r["stats"]["ms"] < 2000


@pytest.mark.asyncio
async def test_slow_tool_is_bounded(monkeypatch):  # 리뷰 9
    async def slow(ctx, name):
        await asyncio.sleep(5)

    monkeypatch.setitem(
        tools.TOOLS,
        "resolve_place",
        tools.Tool(
            "resolve_place", "", {"type": "object", "properties": {"name": {"type": "string"}}, "required": []}, slow
        ),
    )
    monkeypatch.setattr(tools, "TOOL_S", 0.05)
    r = await call(Ctx(now=T0, vessels=[], gps=[]), "resolve_place", {"name": "x"})
    assert r["ok"] is False and "시간 초과" in r["error"]
