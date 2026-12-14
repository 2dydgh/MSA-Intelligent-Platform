"""실시간 감시 — backend/analyst/live_watch.py (가짜 detect/investigate/피드/시계, DB·LLM 없이)"""

from datetime import UTC, datetime, timedelta

import pytest

from backend.analyst import places
from backend.analyst.live_watch import LIVE_AREAS, LiveWatch, keep_candidate, receiving
from backend.analyst.watch_store import Store

T0 = datetime(2026, 12, 9, 0, 0, tzinfo=UTC)
FILLER = [{"mmsi": f"9{i}", "lat": 0.0, "lng": 0.0} for i in range(120)]  # 피드가 살아 있게(≥ 100 척) — 감시 해역 밖


def ships_at(name, n):
    p = places.resolve_place(name)
    return [{"mmsi": f"{name}{i}", "lat": p["lat"], "lng": p["lon"]} for i in range(n)]


def gap(mmsi, t="2026-12-08T22:00Z", witnessed=True, implausible=False):
    return {
        "mmsi": mmsi,
        "lost_time": t,
        "back_time": t,
        "gap_min": 90,
        "dist_km": 5.0,
        "implausible": implausible,
        "witnessed": witnessed,
        "lost_lat": 37.4,
        "lost_lon": 126.45,
        "back_lat": 37.5,
        "back_lon": 126.5,
    }


def ok(text="의심 지표 아님 [r1]"):
    return {"text": text, "evidence": {}, "actions": [], "steps": [], "cards": []}


class Clock:
    def __init__(self, t=T0):
        self.t = t

    def __call__(self):
        return self.t


def mk(tmp_path, detect, investigate=None, vessels=None, clock=None, **kw):
    async def inv(q, now):
        return ok()

    async def no_track(ev):
        return []

    kw.setdefault("track", no_track)
    return LiveWatch(
        detect,
        investigate or inv,
        Store(str(tmp_path / "d.sqlite3")),
        vessels=vessels or (lambda: FILLER + ships_at("인천", 6)),
        now=clock or Clock(),
        tick_s=0,
        **kw,
    )


async def drain(w, n=10):
    for _ in range(n):
        await w.step_once()


def test_live_areas_resolve_within_tool_limit():
    for name in LIVE_AREAS:
        p = places.resolve_place(name)
        assert p and p["radius_km"] <= 50, name


def test_receiving_counts_ships_in_box():
    c = receiving(ships_at("인천", 6) + ships_at("부산", 2) + [{"mmsi": "x", "lat": None, "lng": None}])
    assert c["인천"] == 6 and c["부산"] == 2 and c["도쿄만"] == 0


def test_keep_candidate():
    assert keep_candidate("gap", gap("1")) and not keep_candidate("gap", gap("1", witnessed=False))
    assert keep_candidate("gap", gap("1", witnessed=False, implausible=True)) and keep_candidate(
        "loiter", {"mmsi": "1"}
    )


@pytest.mark.asyncio
async def test_only_receiving_areas_are_scanned(tmp_path):
    asked = []

    async def detect(now, areas):
        asked.append(list(areas))
        return []

    w = mk(tmp_path, detect, vessels=lambda: FILLER + ships_at("인천", 6) + ships_at("부산", 2))
    await w.step_once()
    assert asked == [["인천"]]
    a = {x["name"]: x for x in w.snapshot()["areas"]}
    assert a["인천"]["receiving"] and not a["부산"]["receiving"] and a["부산"]["ships"] == 2


@pytest.mark.asyncio
async def test_feed_down_skips_scan(tmp_path):
    calls = []

    async def detect(now, areas):
        calls.append(1)
        return [("gap", gap("1"), "인천")]

    w = mk(tmp_path, detect, vessels=lambda: ships_at("인천", 50))
    await drain(w, 3)
    assert calls == [] and w.state == "실시간 피드 끊김" and w.reports == []


@pytest.mark.asyncio
async def test_unwitnessed_gap_dropped_implausible_kept(tmp_path):
    async def detect(now, areas):
        return [
            ("gap", gap("1", witnessed=False), "인천"),
            ("gap", gap("2", witnessed=False, implausible=True), "인천"),
        ]

    w = mk(tmp_path, detect)
    await drain(w, 4)
    assert [r["mmsi"] for r in w.reports] == [["2"]] and w.snapshot()["dropped_unwitnessed"] == 1


@pytest.mark.asyncio
async def test_same_ship_once_per_24h(tmp_path):
    t = Clock()
    evs = [("gap", gap("1", t="2026-12-08T22:00Z"), "인천")]

    async def detect(now, areas):
        return evs

    w = mk(tmp_path, detect, clock=t)
    await drain(w, 3)
    assert len(w.reports) == 1
    await w.decide("L1", "dismiss")
    evs[:] = [("gap", gap("1", t="2026-12-09T20:00Z"), "인천")]  # 같은 배 다른 사건
    t.t = T0 + timedelta(hours=23)
    await drain(w, 3)
    assert len(w.reports) == 1
    t.t = T0 + timedelta(hours=25)
    await drain(w, 3)
    assert len(w.reports) == 2 and w.reports[1]["id"] == "L2"


@pytest.mark.asyncio
async def test_failed_report_not_deduped(tmp_path):
    t, n = Clock(), []

    async def detect(now, areas):
        return [("gap", gap("1"), "인천")]

    async def inv(q, now):
        n.append(1)
        return {"text": "분석 모델에 연결할 수 없음"} if len(n) == 1 else ok()

    w = mk(tmp_path, detect, inv, clock=t)
    await drain(w, 3)
    assert [r["status"] for r in w.reports] == ["failed"]
    t.t = T0 + timedelta(minutes=61)  # 실패 뒤 1시간 대기(FAIL_RETRY)만 — 24시간 창엔 안 들어감
    await drain(w, 3)
    assert [r["status"] for r in w.reports] == ["failed", "open"]


@pytest.mark.asyncio
async def test_three_failures_stop_with_reason(tmp_path):
    async def detect(now, areas):
        return [("gap", gap(str(i)), "인천") for i in range(5)]

    async def inv(q, now):
        raise ConnectionError("down")

    w = mk(tmp_path, detect, inv)
    await w.start()
    await __import__("asyncio").wait_for(w._task, 5)  # 3번 실패하면 루프가 스스로 끝난다
    s = w.snapshot()
    assert not s["running"] and s["state"] == "LLM 연결 안 됨 — 다시 시작하세요"
    assert [r["status"] for r in w.reports] == ["failed"] * 3 and s["queued"] == 0


@pytest.mark.asyncio
async def test_open_report_expires_after_24h(tmp_path):
    t = Clock()

    async def detect(now, areas):
        return [("gap", gap("1"), "인천")]

    w = mk(tmp_path, detect, clock=t)
    await drain(w, 3)
    t.t = T0 + timedelta(hours=25)
    await w.step_once()
    s = w.snapshot()
    assert s["open"] == [] and s["closed"][0]["status"] == "expired"
    assert s["stats"]["expired"] == 1 and s["stats"]["decided"] == 0 and s["stats"]["precision"] is None


@pytest.mark.asyncio
async def test_restart_restores_open_and_numbering(tmp_path):
    t = Clock()

    async def detect(now, areas):
        return [("gap", gap("1"), "인천"), ("gap", gap("2"), "인천")]

    w = mk(tmp_path, detect, clock=t)
    await drain(w, 4)
    assert [r["id"] for r in w._open()] == ["L1", "L2"]

    async def detect2(now, areas):
        return [("gap", gap("1"), "인천"), ("gap", gap("3"), "인천")]  # 1 은 24시간 안에 이미 보고됨

    t.t = T0 + timedelta(hours=1)
    w2 = mk(tmp_path, detect2, clock=t)
    await w2._restore()
    assert [r["id"] for r in w2._open()] == ["L1", "L2"]
    await drain(w2, 3)
    assert [(r["id"], r["mmsi"]) for r in w2._open()] == [("L1", ["1"]), ("L2", ["2"]), ("L3", ["3"])]


@pytest.mark.asyncio
async def test_restore_expires_stale_open(tmp_path):
    s = Store(str(tmp_path / "d.sqlite3"))
    s.save_report(
        {
            "id": "L7",
            "key": "gap:1:T",
            "kind": "gap",
            "area": "인천",
            "at": "T",
            "mmsi": ["1"],
            "score": 2.0,
            "title": "t",
            "summary": "s",
            "answer": {},
            "status": "open",
            "created_at": (T0 - timedelta(hours=30)).isoformat(),
        }
    )

    async def detect(now, areas):
        return []

    w = mk(tmp_path, detect)
    await w._restore()
    snap = w.snapshot()
    assert snap["open"] == [] and snap["stats"]["expired"] == 1 and w._no == 7


@pytest.mark.asyncio
async def test_scan_waits_interval(tmp_path):
    t, calls = Clock(), []

    async def detect(now, areas):
        calls.append(now)
        return []

    w = mk(tmp_path, detect, clock=t)
    await w.step_once()
    t.t = T0 + timedelta(minutes=9)
    await w.step_once()
    assert len(calls) == 1
    t.t = T0 + timedelta(minutes=10)
    await w.step_once()
    assert len(calls) == 2 and w.snapshot()["next_scan_at"] == (T0 + timedelta(minutes=20)).isoformat()


@pytest.mark.asyncio
async def test_quota_blocks_new_investigation(tmp_path):
    n = []

    async def detect(now, areas):
        return [("gap", gap(str(i)), "인천") for i in range(7)]

    async def inv(q, now):
        n.append(1)
        return ok()

    w = mk(tmp_path, detect, inv)
    await drain(w, 12)
    assert len(n) == 5 and w.state == "판단 대기" and w.snapshot()["queued"] == 2


@pytest.mark.asyncio
async def test_failed_event_waits_before_retry(tmp_path):
    t, n = Clock(), []

    async def detect(now, areas):
        return [("gap", gap("1"), "인천")]

    async def inv(q, now):
        n.append(1)
        return {"text": "전체 시간 한도"}

    w = mk(tmp_path, detect, inv, clock=t)
    await drain(w, 3)
    t.t = T0 + timedelta(minutes=11)
    await drain(w, 3)
    assert len(n) == 1  # 다음 회차엔 다시 안 함(LLM 낭비·실패 카드 도배 방지)
    t.t = T0 + timedelta(minutes=61)
    await drain(w, 3)
    assert len(n) == 2


@pytest.mark.asyncio
async def test_detect_tool_failure_is_logged(monkeypatch, caplog):
    from backend.analyst import live_watch, tools

    async def bad(ctx, name, args):
        return {"ok": False, "error": "이력 DB 응답 없음"}

    monkeypatch.setattr(tools, "call", bad)
    with caplog.at_level("WARNING"):
        assert await live_watch.default_detect(T0, ["인천"]) == []
    assert "인천" in caplog.text and "이력 DB 응답 없음" in caplog.text


@pytest.mark.asyncio
async def test_looking_while_stopped_still_expires(tmp_path):
    t = Clock()

    async def detect(now, areas):
        return [("gap", gap("1"), "인천")]

    w = mk(tmp_path, detect, clock=t)
    await w.ensure_loaded()
    await drain(w, 3)  # 보고 하나 열림, 감시는 안 돎
    t.t = T0 + timedelta(hours=25)
    await w.ensure_loaded()  # 패널이 들여다봄
    assert w.snapshot()["open"] == [] and w.snapshot()["stats"]["expired"] == 1


@pytest.mark.asyncio
async def test_undo_reopens_and_forgets_decision(tmp_path):
    async def detect(now, areas):
        return [("gap", gap("1"), "인천")]

    w = mk(tmp_path, detect)
    await drain(w, 3)
    await w.decide("L1", "confirm")
    r = await w.decide("L1", "undo")
    assert r["status"] == "open" and w.snapshot()["stats"]["decided"] == 0
    with pytest.raises(KeyError):
        await w.decide("L1", "undo")  # 열린 보고는 되돌릴 게 없다


@pytest.mark.asyncio
async def test_full_quota_still_scans_and_counts_areas(tmp_path):
    """판단 대기 중에도 훑기·수신 표시는 계속 — 조사만 쉰다"""
    t, calls = Clock(), []

    async def detect(now, areas):
        calls.append(now)
        return [("gap", gap(f"{now.minute}{i}"), "인천") for i in range(6)]

    ships = [FILLER + ships_at("인천", 6)]
    w = mk(tmp_path, detect, clock=t, vessels=lambda: ships[0])
    await drain(w, 12)
    assert w.state == "판단 대기" and len(calls) == 1
    ships[0] = FILLER + ships_at("인천", 9)
    t.t = T0 + timedelta(minutes=10)
    await w.step_once()
    assert len(calls) == 2 and w.state == "판단 대기"
    assert {a["name"]: a["ships"] for a in w.snapshot()["areas"]}["인천"] == 9


@pytest.mark.asyncio
async def test_report_draws_its_own_event_first(tmp_path):
    """AI 가 그린 근거엔 대상 배의 끊김이 빠질 수 있다 — 보고 자체 사건을 맨 앞에 넣는다"""

    async def detect(now, areas):
        return [("gap", gap("1"), "인천")]

    w = mk(tmp_path, detect)
    await drain(w, 3)
    a = w.reports[0]["answer"]["actions"][0]
    assert a["action"] == "draw_evidence" and a["rid"] == "focus"
    assert a["items"][0]["from"] == [37.4, 126.45] and a["items"][0]["to"] == [37.5, 126.5]


@pytest.mark.asyncio
async def test_gap_report_carries_code_facts(tmp_path):
    """카드 근거는 AI 문장과 별개로 코드가 계산한 사실 — AI 에게도 같은 사실을 건넨다"""

    async def detect(now, areas):
        return [("gap", gap("1"), "인천")]

    qs = []

    async def inv(q, now):
        qs.append(q)
        return ok()

    async def track(ev):
        t = datetime(2026, 12, 8, 22, 0, tzinfo=UTC).timestamp()
        return [(t - 600, 37.39, 126.45, 10.0), (t, 37.4, 126.45, 10.0)]

    w = mk(tmp_path, detect, inv, track=track)
    await drain(w, 3)
    facts = w.reports[0]["facts"]
    assert facts[0].startswith("90분 끊긴 사이 5.0 km") and any("침로" in f for f in facts)
    assert facts[1] in qs[0]
    assert w.reports[0]["event"]["mmsi"] == "1" and len(w.reports[0]["pre_track"]) == 2
