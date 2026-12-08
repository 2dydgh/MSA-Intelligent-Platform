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
