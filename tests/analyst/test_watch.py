"""감시 루프 — backend/analyst/watch.py · watch_store.py (가짜 detect/investigate, DB·LLM 없이)"""

from datetime import UTC, datetime, timedelta

import pytest

from backend.analyst import watch
from backend.analyst.watch import Watch, event_key, score
from backend.analyst.watch_store import Store

T0 = datetime(2026, 6, 16, tzinfo=UTC)


def gap(mmsi, t="2026-06-16T01:00Z", km=5.0, implausible=False, gap_min=90):
    return {
        "mmsi": mmsi,
        "lost_time": t,
        "back_time": t,
        "gap_min": gap_min,
        "dist_km": km,
        "implausible": implausible,
        "lost_lat": 35.0,
        "lost_lon": 129.1,
        "back_lat": 35.1,
        "back_lon": 129.2,
    }


def answer(text="의심 지표 아님 [r1]"):
    return {"text": text, "evidence": {}, "actions": [], "steps": [], "cards": []}


def mk(tmp_path, detect, investigate, **kw):
    async def no_track(ev):
        return []

    kw.setdefault("track", no_track)
    return Watch(detect, investigate, Store(str(tmp_path / "d.sqlite3")), tick_s=0, **kw)


@pytest.mark.asyncio
async def test_same_event_in_two_windows_is_investigated_once(tmp_path):
    asked = []

    async def detect(now):
        return [("gap", gap("1"), "부산")]  # 겹치는 창마다 같은 사건

    async def investigate(q, now):
        asked.append(q)
        return answer()

    w = mk(tmp_path, detect, investigate)
    w.clock = T0
    for _ in range(6):
        await w.step_once()
    assert len(asked) == 1 and "MMSI 1" in asked[0] and "부산" in asked[0]
    assert [r["status"] for r in w.snapshot()["open"]] == ["open"]


@pytest.mark.asyncio
async def test_same_mmsi_reported_once_per_run(tmp_path):
    n = iter(range(100))

    async def detect(now):
        return [("gap", gap("1", t=f"2026-06-16T0{next(n) % 9}:00Z"), "부산")]  # 같은 배, 다른 사건

    async def investigate(q, now):
        return answer()

    w = mk(tmp_path, detect, investigate)
    w.clock = T0
    for _ in range(6):
        await w.step_once()
    assert len(w.snapshot()["open"]) == 1


@pytest.mark.asyncio
async def test_clock_stops_while_investigating(tmp_path):
    seen = {}

    async def detect(now):
        return [("gap", gap("1"), "부산")]

    async def investigate(q, now):
        s = w.snapshot()
        seen.update(clock=s["clock"], state=s["state"], now=now)
        return answer()

    w = mk(tmp_path, detect, investigate)
    w.clock = T0
    await w.step_once()  # 시계 한 칸 + 후보 잡기
    before = w.snapshot()["clock"]
    await w.step_once()  # 조사
    assert seen["state"] == "AI 조사 중" and seen["clock"] == before == w.snapshot()["clock"]
    assert seen["now"] == T0 + timedelta(hours=1)  # 조사의 '지금' = 재생 시계


@pytest.mark.asyncio
async def test_quota_full_waits_for_human(tmp_path):
    n = iter(range(100))
    calls = []

    async def detect(now):
        return [("gap", gap(str(next(n))), "부산")]

    async def investigate(q, now):
        calls.append(q)
        return answer()

    w = mk(tmp_path, detect, investigate, quota=5)
    w.clock = T0
    while len(w.snapshot()["open"]) < 5:
        await w.step_once()
    clock, k = w.snapshot()["clock"], len(calls)
    await w.step_once()
    s = w.snapshot()
    assert s["state"] == "판단 대기" and s["clock"] == clock and len(calls) == k
    w.decide(s["open"][0]["id"], "dismiss")
    await w.step_once()
    assert w.snapshot()["state"] != "판단 대기"
    assert w.snapshot()["stats"] == {"decided": 1, "confirmed": 0, "precision": 0.0}


@pytest.mark.asyncio
async def test_failed_investigation_not_counted_in_quota(tmp_path):
    async def detect(now):
        return [("gap", gap("1"), "부산"), ("gap", gap("2"), "부산")]

    async def investigate(q, now):
        if "MMSI 1" in q:
            raise RuntimeError("boom")
        return answer("분석 모델에 연결할 수 없음(ConnectError) — 지금까지 한 일: 없음")

    w = mk(tmp_path, detect, investigate)
    w.clock = T0
    for _ in range(3):
        await w.step_once()
    s = w.snapshot()
    assert s["open"] == [] and [r["status"] for r in s["closed"]] == ["failed", "failed"]
    assert s["state"] == "재생 중"


@pytest.mark.asyncio
async def test_ends_at_end_of_history(tmp_path):
    async def detect(now):
        return []

    async def investigate(q, now):
        return answer()

    w = mk(tmp_path, detect, investigate, end=T0 + timedelta(hours=2))
    w.clock = T0
    for _ in range(5):
        await w.step_once()
    s = w.snapshot()
    assert s["state"] == "끝" and s["clock"].startswith("2026-06-16T02:00")


def test_score_order_and_keys():
    a = score("gap", gap("1", implausible=True, km=1.0))
    b = score("gap", gap("1", km=40.0))
    c = score("encounter", {"a": "1", "b": "2", "hours": 30.0})
    d = score("loiter", {"mmsi": "1", "hours": 60.0})
    assert a > b > c > d
    assert event_key("gap", gap("7")) == "gap:7:2026-06-16T01:00Z"
    assert event_key("encounter", {"a": "9", "b": "3", "start_time": "T"}) == "encounter:3:9:T"
    assert event_key("loiter", {"mmsi": "5", "start_time": "T"}) == "loiter:5:T"


def test_store_last_decision_counts(tmp_path):
    s = Store(str(tmp_path / "x" / "d.sqlite3"))  # 디렉터리도 만든다
    rep = {"id": "w1", "kind": "gap", "at": "T", "score": 1.0, "summary": "s", "mmsi": ["1"]}
    s.decide("gap:1:T", rep, "confirm")
    s.decide("gap:1:T", rep, "dismiss")
    s.decide("gap:2:T", rep, "confirm")
    assert s.stats() == {"decided": 2, "confirmed": 1, "precision": 0.5}
    with pytest.raises(ValueError):
        s.decide("gap:3:T", rep, "maybe")


def test_question_template_mentions_facts():
    q = watch.question("gap", gap("440123456", km=12.4, gap_min=420), "부산")
    assert "440123456" in q and "부산" in q and "420분" in q and "12.4 km" in q


@pytest.mark.asyncio
async def test_failed_flag_from_agent_counts_as_failed(tmp_path):
    async def detect(now):
        return [("gap", gap("1"), "부산")]

    async def investigate(q, now):  # 문구가 무엇이든 agent 가 failed 로 표시하면 실패
        return {**answer("분석 모델 응답 오류(KeyError) — 지금까지 한 일: 없음"), "failed": True}

    w = mk(tmp_path, detect, investigate)
    w.clock = T0
    await w.step_once()
    await w.step_once()
    assert w.snapshot()["open"] == [] and w.snapshot()["closed"][0]["status"] == "failed"


@pytest.mark.asyncio
async def test_loop_crash_is_visible_not_silent(tmp_path):
    import asyncio

    async def detect(now):
        raise TypeError("bad event")

    async def investigate(q, now):
        return answer()

    w = mk(tmp_path, detect, investigate)
    await w.start(T0)
    for _ in range(20):
        await asyncio.sleep(0)
    s = w.snapshot()
    assert s["running"] is False and s["state"].startswith("오류")
