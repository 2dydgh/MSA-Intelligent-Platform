"""실시간 충돌 위험 감시 (backend/analyst/collision_watch.py) — 가짜 조사·시계 주입"""

import asyncio
from datetime import UTC, datetime, timedelta

import pytest

from backend.analyst.collision_watch import CollisionWatch
from backend.analyst.watch_store import Store
from backend.vts.alarms import Rule

T0 = datetime(2026, 12, 11, 9, tzinfo=UTC)


class Clock:
    def __init__(self):
        self.t = T0

    def __call__(self):
        return self.t


def risk(a="440000001", b="440000002", sev="caution", lat=35.00, lng=129.05, dcpa=None, tcpa=8.0):
    dcpa = (
        {"danger": 0.3, "caution": 0.6, "warning": 0.9}[sev] if dcpa is None else dcpa
    )  # 등급은 규칙이 DCPA 로 다시 매긴다(AA)
    s = lambda m, la: {
        "mmsi": m,
        "name": f"S{m[-1]}",
        "type": "cargo",
        "lat": la,
        "lng": lng,
        "sog": 10.0,
        "cog": 0.0,
        "country": "KR",
    }
    return {
        "ship_a": s(a, lat),
        "ship_b": s(b, lat + 0.02),
        "tcpa_min": tcpa,
        "dcpa_nm": dcpa,
        "current_dist_nm": 1.2,
        "severity": sev,
        "encounter": "crossing",
        "pair_class": "AA",
    }


def make(tmp_path, verdict="판정: 위험\n근거", fail=False, budget=30, rule=Rule()):
    calls = []

    async def inv(q, now):
        calls.append(q)
        if fail:
            raise ConnectionError("LLM 끊김")
        return {"text": verdict}

    clk = Clock()
    cw = CollisionWatch(store=Store(str(tmp_path / "w.db")), investigate=inv, now=clk, budget=budget, rule=rule)
    return cw, clk, calls


@pytest.mark.asyncio
async def test_new_pair_card_appears_before_investigation(tmp_path):
    cw, _, calls = make(tmp_path)
    await cw.step([risk()])
    snap = cw.snapshot()
    assert len(snap["open"]) == 1 and snap["open"][0]["verdict"] is None and snap["open"][0]["id"] == "C1"
    assert snap["open"][0]["kind"] == "collision" and snap["open"][0]["rule"]["dcpa_nm"] == 0.6
    await cw.drain()
    assert cw.snapshot()["open"][0]["verdict"] == "위험" and len(calls) == 1 and "440000001" in calls[0]


@pytest.mark.asyncio
async def test_same_pair_one_card(tmp_path):
    cw, clk, _ = make(tmp_path)
    for i in range(5):
        clk.t = T0 + timedelta(seconds=10 * i)
        await cw.step([risk(sev="danger" if i == 3 else "caution")])
    assert len(cw.snapshot()["open"]) == 1 and cw.snapshot()["open"][0]["rule"]["severity"] == "danger"
    clk.t = T0 + timedelta(minutes=12)  # 10분 넘게 끊겼다 다시 → 새 에피소드
    await cw.step([risk()])
    assert len(cw.snapshot()["open"]) == 2


@pytest.mark.asyncio
async def test_normal_verdict_collapses_not_deletes(tmp_path):
    cw, _, _ = make(tmp_path, verdict="판정: 정상 작업\n예인선")
    await cw.step([risk()])
    await cw.drain()
    s = cw.snapshot()
    assert s["open"] == [] and len(s["collapsed"]) == 1 and s["collapsed"][0]["collapsed"] == "정상 작업"


@pytest.mark.asyncio
async def test_budget_full_collapses_non_danger_keeps_danger(tmp_path):
    cw, _, _ = make(tmp_path, budget=2)
    await cw.step([risk("1", "2"), risk("3", "4")])  # 정원 2 가 찬다
    await cw.step([risk("5", "6"), risk("7", "8", sev="danger")])  # 그 뒤 주의는 접고, 위험은 펼친다
    s = cw.snapshot()
    assert len(s["open"]) == 3 and ["7", "8"] in [r["mmsi"] for r in s["open"]]  # 위험 등급은 정원을 넘어도 펼친다
    assert [(r["collapsed"], r["rule"]["severity"]) for r in s["collapsed"]] == [("정원 초과", "caution")]
    assert s["budget"] == 2 and s["shown_last_hour"] == 3


@pytest.mark.asyncio
async def test_investigation_failure_keeps_card(tmp_path):
    cw, _, _ = make(tmp_path, fail=True)
    await cw.step([risk()])
    await cw.drain()
    r = cw.snapshot()["open"][0]
    assert r["verdict"] == "조사 실패" and r["status"] == "open"


@pytest.mark.asyncio
async def test_outside_box_and_inner_basin_ignored(tmp_path):
    cw, _, _ = make(tmp_path)
    await cw.step([risk(lat=37.4, lng=126.5), risk(lat=35.09, lng=129.09)])  # 인천 · 북항 안쪽
    assert cw.snapshot()["open"] == [] and cw.snapshot()["collapsed"] == []


@pytest.mark.asyncio
async def test_tuned_rule_drops_weak_alarm(tmp_path):
    cw, _, _ = make(tmp_path, rule=Rule(k=0.4, tcpa_max=10.0))
    await cw.step([risk(dcpa=0.45), risk("3", "4", dcpa=0.1, tcpa=12.0)])  # AA 주의 1.0×0.4=0.4 넘음 · TCPA 10분 넘음
    assert cw.snapshot()["open"] == []


@pytest.mark.asyncio
async def test_restart_restores(tmp_path):
    cw, clk, _ = make(tmp_path)
    await cw.step([risk()])
    await cw.drain()
    cw2 = CollisionWatch(store=Store(str(tmp_path / "w.db")), investigate=None, now=clk)
    await cw2.ensure_loaded()
    assert [r["id"] for r in cw2.snapshot()["open"]] == ["C1"] and cw2.snapshot()["open"][0]["verdict"] == "위험"
    await cw2.step([risk("3", "4")])
    assert sorted(r["id"] for r in cw2.snapshot()["open"]) == ["C1", "C2"]
    await cw2.step([risk()])  # 복원된 에피소드가 이어진다 — 새 카드 아님
    assert len(cw2.snapshot()["open"]) == 2


@pytest.mark.asyncio
async def test_decide_confirm_and_undo(tmp_path):
    cw, _, _ = make(tmp_path)
    await cw.step([risk()])
    await cw.decide("C1", "confirm")
    assert cw.snapshot()["open"][0]["status"] == "confirmed"
    await cw.decide("C1", "undo")
    assert cw.snapshot()["open"][0]["status"] == "open"
    with pytest.raises(KeyError):
        await cw.decide("C9", "confirm")


@pytest.mark.asyncio
async def test_escalation_to_danger_reopens_budget_collapsed(tmp_path):
    cw, clk, _ = make(tmp_path, budget=1)
    await cw.step([risk("1", "2"), risk("3", "4")])
    assert [r["collapsed"] for r in cw.snapshot()["collapsed"]] == ["정원 초과"]
    clk.t = T0 + timedelta(seconds=10)
    await cw.step([risk("3", "4", sev="danger")])
    s = cw.snapshot()
    assert s["collapsed"] == [] and len(s["open"]) == 2


@pytest.mark.asyncio
async def test_open_sorted_danger_first(tmp_path):
    cw, clk, _ = make(tmp_path)
    await cw.step([risk("5", "6", sev="warning")])
    clk.t = T0 + timedelta(seconds=10)
    await cw.step([risk("3", "4")])
    clk.t = T0 + timedelta(seconds=20)
    await cw.step([risk("1", "2", sev="danger")])  # 가장 늦게 온 위험이 맨 위
    assert [r["rule"]["severity"] for r in cw.snapshot()["open"]] == ["danger", "caution", "warning"]


@pytest.mark.asyncio
async def test_restart_marks_unfinished_investigations(tmp_path):
    cw, clk, _ = make(tmp_path)
    await cw.step([risk()])
    cw._worker.cancel()  # kill -9 — 조사 전에 죽음
    cw2 = CollisionWatch(store=Store(str(tmp_path / "w.db")), investigate=None, now=clk)
    await cw2.ensure_loaded()
    assert cw2.snapshot()["open"][0]["verdict"] == "조사 실패(서버 재시작)"


@pytest.mark.asyncio
async def test_concurrent_load_and_step_keep_card(tmp_path):
    cw, _, _ = make(tmp_path)
    await asyncio.gather(cw.step([risk("1", "2")]), cw.step([risk("3", "4")]), cw.ensure_loaded())
    assert sorted(r["id"] for r in cw.snapshot()["open"]) == ["C1", "C2"]
