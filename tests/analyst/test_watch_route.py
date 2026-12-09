"""감시 API — backend/routers/watch.py (가짜 detect/investigate 로 만든 Watch)"""
from datetime import datetime, timezone

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.analyst.watch import Watch
from backend.analyst.watch_store import Store
from backend.routers import watch as route


def make(tmp_path):
    async def detect(now):
        return [("gap", {"mmsi": "1", "lost_time": "T", "gap_min": 60, "dist_km": 3.0, "implausible": False}, "부산")]

    async def investigate(q, now):
        return {"text": "ok", "evidence": {}, "actions": [], "steps": [], "cards": []}

    w = Watch(detect, investigate, Store(str(tmp_path / "d.sqlite3")), tick_s=0.01)
    app = FastAPI()
    app.include_router(route.router, prefix="/api/v1")
    app.dependency_overrides[route.get_watch] = lambda: w
    return w, TestClient(app)


def test_start_twice_one_loop_then_stop(tmp_path):
    w, c = make(tmp_path)
    with c:
        s = c.post("/api/v1/watch/start", json={"from": "2026-06-16T00:00Z"}).json()
        assert s["running"] is True and s["clock"].startswith("2026-06-16")
        task = w._task
        c.post("/api/v1/watch/start", json={})
        assert w._task is task
        s = c.post("/api/v1/watch/stop").json()
        assert s["running"] is False and s["state"] == "멈춤"


def test_decision_validation(tmp_path):
    w, c = make(tmp_path)
    assert c.post("/api/v1/watch/reports/w9/decision", json={"decision": "confirm"}).status_code == 404
    assert c.post("/api/v1/watch/reports/w1/decision", json={"decision": "maybe"}).status_code == 422
    w.reports.append({"id": "w1", "key": "gap:1:T", "kind": "gap", "status": "open", "mmsi": ["1"]})
    s = c.post("/api/v1/watch/reports/w1/decision", json={"decision": "confirm"}).json()
    assert s["stats"]["confirmed"] == 1 and s["open"] == []
    assert c.get("/api/v1/watch/state").json()["closed"][0]["status"] == "confirmed"


def make_both(tmp_path):
    from backend.analyst.live_watch import LiveWatch
    w, c = make(tmp_path)
    p = {"lat": 37.40, "lng": 126.45}

    async def ldetect(now, areas):
        return [("gap", {"mmsi": "7", "lost_time": "L", "gap_min": 60, "dist_km": 3.0, "implausible": False, "witnessed": True}, "인천")]

    async def linv(q, now):
        return {"text": "ok", "evidence": {}, "actions": [], "steps": [], "cards": []}
    lw = LiveWatch(ldetect, linv, w.store, vessels=lambda: [dict(p, mmsi=str(i)) for i in range(120)], tick_s=0.01)
    c.app.dependency_overrides[route.get_live] = lambda: lw
    route._MODE = "replay"
    return w, lw, c


def _wait_open(c, n=1):
    import time
    for _ in range(200):
        s = c.get("/api/v1/watch/state").json()
        if len(s["open"]) >= n:
            return s
        time.sleep(0.01)
    return s


def test_start_live_then_state_is_live(tmp_path):
    w, lw, c = make_both(tmp_path)
    with c:
        s = c.post("/api/v1/watch/start", json={"mode": "live"}).json()
        assert s["mode"] == "live" and s["running"] is True
        assert c.get("/api/v1/watch/state").json()["mode"] == "live"
        c.post("/api/v1/watch/stop")
        assert lw.snapshot()["running"] is False


def test_replay_start_stops_live_and_live_resumes(tmp_path):
    w, lw, c = make_both(tmp_path)
    with c:
        c.post("/api/v1/watch/start", json={"mode": "live"})
        assert _wait_open(c)["open"][0]["id"] == "L1"
        s = c.post("/api/v1/watch/start", json={"mode": "replay", "from": "2026-06-16T00:00Z"}).json()
        assert s["mode"] == "replay" and lw.snapshot()["running"] is False
        assert all(r["id"].startswith("w") for r in c.get("/api/v1/watch/state").json()["open"])
        c.post("/api/v1/watch/stop")
        s = c.post("/api/v1/watch/start", json={"mode": "live"}).json()
        assert s["mode"] == "live" and [r["id"] for r in s["open"]] == ["L1"]
        c.post("/api/v1/watch/stop")


def test_decision_routes_by_id_prefix(tmp_path):
    w, lw, c = make_both(tmp_path)
    with c:
        c.post("/api/v1/watch/start", json={"mode": "live"})
        _wait_open(c)
        c.post("/api/v1/watch/stop")
        s = c.post("/api/v1/watch/reports/L1/decision", json={"decision": "confirm"}).json()
        assert s["mode"] == "live" and s["stats"]["confirmed"] == 1 and s["open"] == []
        assert w.snapshot()["stats"]["confirmed"] == 0
        assert c.post("/api/v1/watch/reports/L9/decision", json={"decision": "confirm"}).status_code == 404


def test_start_without_mode_is_replay(tmp_path):
    w, lw, c = make_both(tmp_path)
    with c:
        s = c.post("/api/v1/watch/start", json={}).json()
        assert s["mode"] == "replay" and s["clock"].startswith("2026-06-10")
        c.post("/api/v1/watch/stop")


def test_state_can_peek_other_mode(tmp_path):
    w, lw, c = make_both(tmp_path)
    with c:
        assert c.get("/api/v1/watch/state?mode=live").json()["mode"] == "live"
        assert c.get("/api/v1/watch/state").json()["mode"] == "replay"   # 들여다봐도 모드는 안 바뀜


def test_live_reports_visible_and_decidable_without_starting(tmp_path):
    """서버 재시작 뒤 — 감시를 켜지 않아도 밤사이 열린 보고를 보고 판단할 수 있다"""
    w, lw, c = make_both(tmp_path)
    w.store.save_report({"id": "L5", "key": "gap:7:T", "kind": "gap", "area": "인천", "at": "T", "mmsi": ["7"], "score": 2.0,
                         "title": "t", "summary": "s", "answer": {"text": "a"}, "status": "open",
                         "created_at": datetime.now(timezone.utc).isoformat()})
    with c:
        s = c.get("/api/v1/watch/state?mode=live").json()
        assert s["running"] is False and [r["id"] for r in s["open"]] == ["L5"]
        s = c.post("/api/v1/watch/reports/L5/decision", json={"decision": "dismiss"}).json()
        assert s["open"] == [] and s["stats"]["decided"] == 1 and lw.snapshot()["running"] is False
