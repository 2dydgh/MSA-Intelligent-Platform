"""화면 조작 도구 — backend/analyst/screen.py: 예전 처리 함수 재사용, 닫힌 횡요각 화면은 서버가 먼저 거절, 재생 감시 중 차단"""

from datetime import UTC, datetime

import pytest

from backend.analyst import screen, tools
from backend.analyst.tools import Ctx, call

NOW = datetime(2026, 6, 16, 12, tzinfo=UTC)
V = {"mmsi": 440999001, "name": "ONLY IN CTX", "type": "cargo", "lat": 35.05, "lng": 129.1, "sog": 5, "cog": 90}


def ctx(**kw):
    return Ctx(now=NOW, vessels=[V], gps=[], **kw)


def test_screen_tools_registered():
    for n in screen.SCREEN_TOOLS:
        assert n in tools.TOOLS
        assert tools.TOOLS[n].screen == (n != "get_hazard_summary")


@pytest.mark.asyncio
async def test_plan_route_emits_action():
    c = ctx()
    r = await call(c, "plan_route", {"from": "busan", "to": "gwangyang", "size_class": "E"})
    assert r["ok"], r
    assert c.actions[-1]["action"] == "plan_route" and c.actions[-1]["sizeClass"] == "E"
    assert "action" not in r["data"]  # 모델에겐 짧은 확인만


@pytest.mark.asyncio
async def test_plan_route_refused_when_no_drawable_route():
    # searoute 가 부산·울산을 같은 꼭짓점 하나로 합쳐 선을 못 그린다 — 화면에 아무것도 안 그려지는데 '표시했습니다' 라고 하지 않게
    c = ctx()
    r = await call(c, "plan_route", {"from": "busan", "to": "ulsan"})
    assert not r["ok"] and "가깝" in r["error"]
    assert c.actions == []


@pytest.mark.asyncio
async def test_roll_tool_refused_when_closed():
    c = ctx()
    r = await call(c, "set_roll_camera", {"view": "stern"})
    assert not r["ok"] and "어느 배" in r["error"]
    assert c.actions == []


@pytest.mark.asyncio
async def test_closed_roll_screen_opens_known_ship_first():
    # 닫힌 화면 — 지도에서 고른 배, 없으면 직전 횡요각 배를 서버가 먼저 연다(모델이 '열어 드릴까요?' 로 멈추지 않게)
    other = {**V, "mmsi": 440999002, "name": "OTHER"}
    sel = {"mmsi": V["mmsi"], "name": V["name"]}
    last = {"mmsi": other["mmsi"], "name": "OTHER"}
    c = Ctx(now=NOW, vessels=[V, other], gps=[], screen={"selected_ship": sel, "last_roll_ship": last})
    r = await call(c, "set_roll_camera", {"view": "top"})
    assert r["ok"], r
    assert [a["action"] for a in c.actions] == ["open_roll_viewer", "set_roll_camera"]
    assert c.actions[0]["mmsi"] == V["mmsi"]
    c = Ctx(now=NOW, vessels=[V, other], gps=[], screen={"last_roll_ship": last})
    assert (await call(c, "trigger_capsize", {}))["ok"]
    assert c.actions[0]["mmsi"] == other["mmsi"]


@pytest.mark.asyncio
async def test_closed_roll_screen_without_ship_asks():
    c = ctx()
    r = await call(c, "trigger_capsize", {})
    assert not r["ok"] and "어느 배" in r["error"] and c.actions == []


@pytest.mark.asyncio
async def test_roll_tool_allowed_after_open_in_same_turn():
    c = ctx()
    assert (await call(c, "open_roll_viewer", {"mmsi": V["mmsi"]}))["ok"]
    assert (await call(c, "set_roll_camera", {"view": "stern"}))["ok"]
    assert [a["action"] for a in c.actions] == ["open_roll_viewer", "set_roll_camera"]


@pytest.mark.asyncio
async def test_roll_tool_allowed_when_screen_open():
    c = ctx(screen={"roll_viewer": {"mmsi": V["mmsi"]}})
    assert (await call(c, "set_turn_scenario", {"active": True}))["ok"]


@pytest.mark.asyncio
async def test_screen_tools_blocked_in_replay():
    c = ctx(replay=True)
    assert not (await call(c, "plan_route", {"from": "busan", "to": "ulsan"}))["ok"]
    assert (await call(c, "show_on_map", {"lat": 35.0, "lon": 129.0}))["ok"]


@pytest.mark.asyncio
async def test_open_roll_viewer_uses_ctx_vessels():
    c = ctx()
    r = await call(c, "open_roll_viewer", {"mmsi": V["mmsi"]})
    assert r["ok"], r
    assert c.actions[-1]["mmsi"] == V["mmsi"]


@pytest.mark.asyncio
async def test_legacy_error_becomes_tool_error():
    c = ctx()
    r = await call(c, "open_roll_viewer", {"mmsi": 123})
    assert not r["ok"] and "찾을 수 없" in r["error"] and c.actions == []


@pytest.mark.asyncio
async def test_watch_investigations_get_no_screen_tools():
    # 감시 조사엔 브라우저가 없다 — 화면 도구를 보이지도, 부르지도 못하게(보고서에 '켰습니다' 같은 거짓이 안 들어가게)
    for mod in ("live_watch", "collision_watch", "watch"):
        import importlib

        m = importlib.import_module(f"backend.analyst.{mod}")
        seen = {}

        async def fake_run(q, history, context, *, ctx, seen=seen):
            seen["ctx"] = ctx
            return {}

        from backend.analyst import agent

        orig, agent.run = agent.run, fake_run
        try:
            await m.default_investigate("q", NOW)
        finally:
            agent.run = orig
        assert seen["ctx"].ui is False, mod
    c = ctx(ui=False)
    assert not (await call(c, "toggle_hazard_zones", {"on": True}))["ok"]
    names = {s["function"]["name"] for s in tools.openai_schemas(screen=False)}
    assert "plan_route" not in names and "get_hazard_summary" in names and "show_on_map" in names


@pytest.mark.asyncio
async def test_agent_hides_screen_tools_from_watch_llm():
    from backend.analyst import agent

    got = []

    async def llm(msgs, schemas):
        got.append({s["function"]["name"] for s in schemas or []})
        return {"role": "assistant", "content": "끝"}

    await agent.run("q", [], {}, ctx=ctx(ui=False), llm=llm)
    await agent.run("q", [], {}, ctx=ctx(), llm=llm)
    assert "plan_route" not in got[0] and "plan_route" in got[1]
