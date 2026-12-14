"""도구 층 — backend/analyst/tools.py: 오류는 예외가 아니라 결과, 결과 id, 범위 제한, 요청 카드, 스냅샷"""

from datetime import UTC, datetime

import pytest

from backend.analyst import db
from backend.analyst.tools import Ctx, call, openai_schemas

NOW = datetime(2026, 6, 16, 12, tzinfo=UTC)
BUSAN = [34.95, 128.95, 35.15, 129.25]
V = {
    "mmsi": 440123456,
    "name": "TEST MARU",
    "type": "tanker",
    "lat": 35.05,
    "lng": 129.1,
    "sog": 0.5,
    "cog": 90.0,
    "imo": 9074728,
    "length": 12,
    "beam": 4,
    "country": "South Korea",
    "destination": "BUSAN",
}


def ctx(**kw):
    return Ctx(now=NOW, vessels=[V], gps=[], **kw)


def test_schemas_are_openai_function_tools():
    s = openai_schemas()
    names = {t["function"]["name"] for t in s}
    assert {"resolve_place", "find_encounters", "check_identity", "request_unitower_search", "show_on_map"} <= names
    assert all(t["type"] == "function" and t["function"]["parameters"]["type"] == "object" for t in s)


@pytest.mark.asyncio
async def test_unknown_tool_and_bad_args_are_results_not_exceptions():
    c = ctx()
    r = await call(c, "no_such_tool", {})
    assert r["ok"] is False and "모르는 도구" in r["error"]
    r = await call(c, "find_ais_gaps", {"area": BUSAN})  # start·end 없음
    assert r["ok"] is False and "start" in r["error"]
    r = await call(c, "find_ais_gaps", {"area": [1, 2], "start": "2026-06-16T00:00Z", "end": "2026-06-16T06:00Z"})
    assert r["ok"] is False


@pytest.mark.asyncio
async def test_range_error_becomes_tool_error():
    r = await call(ctx(), "find_encounters", {"area": BUSAN, "start": "2026-06-10T00:00Z", "end": "2026-06-18T00:00Z"})
    assert r["ok"] is False and "범위를 줄이세요" in r["error"]


@pytest.mark.asyncio
async def test_history_down_is_reported(monkeypatch):
    async def down(*a, **k):
        raise db.HistoryUnavailable("이력 DB 사용 불가: refused")

    monkeypatch.setattr(db, "fetch_tracks_typed", down)
    r = await call(ctx(), "find_ais_gaps", {"area": BUSAN, "start": "2026-06-16T00:00Z", "end": "2026-06-16T06:00Z"})
    assert r["ok"] is False and "이력 DB 사용 불가" in r["error"]


@pytest.mark.asyncio
async def test_out_of_history_range_is_not_empty_result(monkeypatch):
    async def out(*a, **k):
        raise db.OutOfHistory("이력 범위 밖 — 기록은 …")

    monkeypatch.setattr(db, "fetch_tracks", out)
    r = await call(ctx(), "find_loitering", {"area": BUSAN, "start": "2026-04-01T00:00Z", "end": "2026-04-02T00:00Z"})
    assert r["ok"] is False and "이력 범위 밖" in r["error"]


@pytest.mark.asyncio
async def test_history_tool_runs_analytics_on_fetched_tracks(monkeypatch):
    async def fake(area, start, end, types=None):
        return {"440123456": [(1781568000.0, 35.0, 129.1, 10.0), (1781571600.0, 35.14, 129.1, 10.0)]}, {
            "440123456": "tanker"
        }  # 1시간 15 km (해역 안 — 실제 조회는 해역 밖 점을 안 줌)

    monkeypatch.setattr(db, "fetch_tracks_typed", fake)
    r = await call(ctx(), "find_ais_gaps", {"area": BUSAN, "start": "2026-06-16T00:00Z", "end": "2026-06-16T06:00Z"})
    [g] = r["data"]["events"]
    assert r["ok"] and g["mmsi"] == "440123456" and g["gap_min"] == 60 and g["lost_time"].startswith("2026-")
    assert g["ship_type"] == "tanker"
    assert r["data"]["total"] == 1


@pytest.mark.asyncio
async def test_request_tool_only_returns_card(monkeypatch):
    import httpx

    monkeypatch.setattr(httpx, "AsyncClient", lambda *a, **k: (_ for _ in ()).throw(AssertionError("전송하면 안 됨")))
    c = ctx()
    r = await call(c, "request_unitower_search", {"mmsi": 440123456})
    card = r["data"]["card"]
    assert r["ok"] and card["kind"] == "unitower_cue" and c.cards == [card]
    assert card["cue"] == {
        "mmsi": 440123456,
        "name": "TEST MARU",
        "lat": 35.05,
        "lng": 129.1,
        "sog": 0.5,
        "cog": 90.0,
        "minutes_dark": 0,
    }
    r = await call(c, "request_unitower_search", {"mmsi": 440999999})
    assert r["ok"] is False and "위치를 모름" in r["error"]


@pytest.mark.asyncio
async def test_rids_increment_and_are_stored():
    c = ctx()
    a = await call(c, "resolve_place", {"name": "부산 앞바다"})
    b = await call(c, "resolve_place", {"name": "아틀란티스"})
    assert (a["rid"], b["rid"]) == ("r1", "r2") and set(c.results) == {"r1", "r2"}
    assert a["ok"] and b["ok"] is False and c.results["r1"]["tool"] == "resolve_place"


@pytest.mark.asyncio
async def test_live_tools_use_ctx_snapshot():
    c = ctx()
    r = await call(c, "search_ships", {"area": BUSAN, "type": "tanker"})
    assert [v["mmsi"] for v in r["data"]["ships"]] == [440123456]
    r = await call(c, "get_ship", {"mmsi": 440123456})
    assert r["data"]["name"] == "TEST MARU" and r["data"]["length"] == 12
    r = await call(c, "check_identity", {"mmsi": 440123456})
    assert {f["code"] for f in r["data"]["flags"]} == {"imo_checksum", "size_type"}


@pytest.mark.asyncio
async def test_show_on_map_emits_fly_to():
    c = ctx()
    r = await call(c, "show_on_map", {"lat": 35.05, "lon": 129.1, "label": "조우 지점"})
    assert r["ok"] and c.actions == [{"action": "fly_to", "lat": 35.05, "lon": 129.1, "zoom": 11, "label": "조우 지점"}]


@pytest.mark.asyncio
async def test_check_identity_checks_mmsi_format_even_when_not_live():
    r = await call(ctx(), "check_identity", {"mmsi": 123456789})
    assert r["ok"] and [f["code"] for f in r["data"]["flags"]] == ["mid"] and r["data"]["live"] is False


@pytest.mark.asyncio
async def test_gaps_tool_counts_stationary_gaps_separately(monkeypatch):
    tr = {
        "S": [(0, 35.1, 129.04, 0), (3600, 35.1, 129.04, 0)],  # 서 있던 배
        "M": [(0, 35.0, 129.2, 8), (3600, 35.1, 129.2, 8)],
    }  # 11 km 이동

    async def fetch(*a, **k):
        return tr, {"S": "cargo", "M": "cargo"}

    monkeypatch.setattr(db, "fetch_tracks_typed", fetch)
    r = await call(ctx(), "find_ais_gaps", {"area": BUSAN, "start": "2026-06-16T00:00Z", "end": "2026-06-16T06:00Z"})
    assert r["ok"] and r["data"]["total"] == 1 and r["data"]["stationary_gaps"] == 1
    assert [e["mmsi"] for e in r["data"]["events"]] == ["M"]


def _pair(a, b, lat, lng, **kw):
    s = lambda m: {
        "mmsi": m,
        "name": f"S{m}",
        "type": "cargo",
        "lat": lat,
        "lng": lng,
        "sog": 10.0,
        "cog": 0.0,
        "country": "X",
    }
    return {"ship_a": s(a), "ship_b": s(b), "tcpa_min": 5.0, "dcpa_nm": 0.2, "current_dist_nm": 1.0, **kw}


@pytest.mark.asyncio
async def test_collision_risks_same_data_as_collision_tab():
    risks = {
        "distance": [
            _pair(1, 2, 35.05, 129.1, severity="caution"),
            _pair(3, 4, 35.0, 129.0, severity="danger"),
            _pair(5, 6, 1.3, 103.8, severity="danger"),
        ],
        "ml": [_pair(1, 2, 35.05, 129.1, risk_level=3, risk_label="위험")],
        "ml_available": True,
    }
    c = ctx(collisions=risks)
    r = await call(c, "get_collision_risks", {"area": BUSAN})
    d = r["data"]
    assert [p["mmsi"] for p in d["distance"]["pairs"]] == [[3, 4], [1, 2]]  # 위험 → 경고 순, 부산 밖 제외
    assert d["distance"]["total"] == 2 and d["ml"]["available"] is True and d["ml"]["pairs"][0]["risk_label"] == "위험"
    r = await call(c, "get_collision_risks", {"severity": "danger"})  # 해역 없으면 전체(전 세계 피드)
    assert {tuple(p["mmsi"]) for p in r["data"]["distance"]["pairs"]} == {(3, 4), (5, 6)}


@pytest.mark.asyncio
async def test_collision_risks_flags_stale_ml():
    c = ctx(collisions={"distance": [], "ml": [], "ml_available": False})
    r = await call(c, "get_collision_risks", {})
    assert r["data"]["ml"]["available"] is False and "note" in r["data"]["ml"]


@pytest.mark.asyncio
async def test_replay_blocks_future_and_live_tools():
    c = Ctx(now=NOW, vessels=[V], gps=[], replay=True)
    r = await call(c, "find_ais_gaps", {"area": BUSAN, "start": "2026-06-16T00:00Z", "end": "2026-06-16T13:00Z"})
    assert r["ok"] is False and "재생 시각" in r["error"] and r.get("bad_args")
    for name, args in [
        ("get_ship", {"mmsi": V["mmsi"]}),
        ("search_ships", {}),
        ("get_collision_risks", {}),
        ("next_satellite_passes", {"lat": 35.0, "lon": 129.0}),
        ("request_unitower_search", {"mmsi": 1}),
    ]:
        r = await call(c, name, args)
        assert r["ok"] is False and "실시간" in r["error"], name
    r = await call(c, "area_around", {"mmsi": V["mmsi"]})  # mmsi 로 해역 잡기도 실시간 피드를 본다
    assert r["ok"] is False and "실시간" in r["error"]


@pytest.mark.asyncio
async def test_replay_identity_does_not_read_live_feed():
    c = Ctx(now=NOW, vessels=None, gps=[], replay=True)  # live() 를 부르면 실제 피드를 건드린다
    r = await call(c, "check_identity", {"mmsi": 440123456})
    assert r["ok"] and r["data"]["live"] is False and c.vessels is None


@pytest.mark.asyncio
async def test_find_ais_gaps_marks_witnessed_and_keeps_events_inside(monkeypatch):
    seen = {}
    t0 = 1781568000.0

    async def fake(area, start, end, types=None):
        seen["area"] = area
        tr = {
            "1": [(t0, 35.05, 129.1, 10.0), (t0 + 3600, 35.10, 129.1, 10.0)],  # 사각형 안 끊김
            "2": [(t0 + 1800, 35.06, 129.1, 1.0)],  # 증인
            "3": [(t0, 35.17, 129.1, 10.0), (t0 + 3600, 35.17, 129.2, 10.0)],
        }  # 여백(북쪽 밖)에서 생긴 끊김
        return tr, {}

    monkeypatch.setattr(db, "fetch_tracks_typed", fake)
    r = await call(ctx(), "find_ais_gaps", {"area": BUSAN, "start": "2026-06-16T00:00Z", "end": "2026-06-16T06:00Z"})
    assert seen["area"][2] > BUSAN[2]  # 넓혀서 한 번 조회
    [g] = r["data"]["events"]
    assert g["mmsi"] == "1" and g["witnessed"] is True


@pytest.mark.asyncio
async def test_witness_runs_off_event_loop(monkeypatch):
    import threading

    from backend.analyst import analytics

    where = []
    real = analytics.witnessed

    def spy(*a, **k):
        where.append(threading.current_thread() is threading.main_thread())
        return real(*a, **k)

    async def fake(area, start, end, types=None):
        return {"1": [(1781568000.0, 35.05, 129.1, 10.0), (1781571600.0, 35.10, 129.1, 10.0)]}, {}

    monkeypatch.setattr(db, "fetch_tracks_typed", fake)
    monkeypatch.setattr(analytics, "witnessed", spy)
    await call(ctx(), "find_ais_gaps", {"area": BUSAN, "start": "2026-06-16T00:00Z", "end": "2026-06-16T06:00Z"})
    assert where == [False]


@pytest.mark.asyncio
async def test_long_span_gap_query_is_not_padded(monkeypatch):
    seen = {}

    async def fake(area, start, end, types=None):
        seen["area"] = area
        return {}, {}

    monkeypatch.setattr(db, "fetch_tracks_typed", fake)
    await call(ctx(), "find_ais_gaps", {"area": BUSAN, "start": "2026-06-13T00:00Z", "end": "2026-06-16T00:00Z"})
    assert list(seen["area"]) == BUSAN  # 며칠치 채팅 질의는 예전 그대로(행 상한·시간 한도 회귀 없음)
