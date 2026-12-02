import time

from fastapi.testclient import TestClient

from backend.main import app
from backend.services import ais_stream

client = TestClient(app)


def test_dark_ships_route_returns_registered_entries():
    mmsi = 999200001
    now = time.time()
    with ais_stream._vessels_lock:
        ais_stream._dark_vessels[mmsi] = {
            "mmsi": mmsi,
            "name": "TEST-ROUTE",
            "lat": 35.0,
            "lng": 129.0,
            "vessel_type": "cargo",
            "lost_at": now - 3600,
        }
    try:
        resp = client.get("/api/v1/ships/dark")
        assert resp.status_code == 200
        data = resp.json()
        assert data["total"] == len(data["dark_ships"])
        entry = next(d for d in data["dark_ships"] if d["mmsi"] == mmsi)
        assert entry["name"] == "TEST-ROUTE"
        assert entry["radius_max_nm"] == 24.0
        assert entry["radius_nm"] < entry["radius_max_nm"] and "pred_lat" in entry and "pred_lng" in entry
    finally:
        with ais_stream._vessels_lock:
            ais_stream._dark_vessels.pop(mmsi, None)


def test_dark_ships_route_empty_list_when_none_dark():
    with ais_stream._vessels_lock:
        ais_stream._dark_vessels.clear()
    resp = client.get("/api/v1/ships/dark")
    assert resp.status_code == 200
    assert resp.json() == {"dark_ships": [], "total": 0}


# ── 다크쉽 → UniTower 수색 요청 ──
def test_unitower_cue_converts_and_forwards(monkeypatch):
    from backend.routers import ships
    sent = {}

    async def fake_post(url, payload):
        sent["url"], sent["payload"] = url, payload
        return 200, {"ok": True, "id": "M-1"}

    monkeypatch.setattr(ships, "_post_unitower", fake_post)
    resp = client.post("/api/v1/ships/dark/cue", json={"mmsi": 440155380, "name": "유조선 X", "lat": 35.08, "lng": 129.1,
                                                         "sog": 10.0, "cog": 90.0, "minutes_dark": 40})
    assert resp.status_code == 200 and resp.json() == {"ok": True, "id": "M-1"}
    p = sent["payload"]
    assert sent["url"].endswith("/api/cues") and p["ref"] == "440155380" and p["lon"] == 129.1 and p["lost_min_ago"] == 40
    assert abs(p["speed_mps"] - 5.144) < 1e-3 and p["max_speed_mps"] >= p["speed_mps"] and p["course_deg"] == 90.0


def test_unitower_cue_reports_unitower_down(monkeypatch):
    from backend.routers import ships

    async def down(url, payload):
        raise OSError("connection refused")

    monkeypatch.setattr(ships, "_post_unitower", down)
    resp = client.post("/api/v1/ships/dark/cue", json={"mmsi": 1, "lat": 35.08, "lng": 129.1, "sog": 5, "cog": 0, "minutes_dark": 40})
    assert resp.status_code == 503 and "UniTower" in resp.json()["detail"]


def test_unitower_cue_status_keyed_by_mmsi(monkeypatch):
    # UniTower 가 단서 진행 상태(대기·계획·수색 중·발견·인계·종료)를 돌려주면 MMSI 로 찾게 바꿔 준다
    from backend.routers import ships

    async def fake_get(url):
        assert url.endswith("/api/cues")
        return {"cues": [{"id": "M-1", "ref": "999000001", "status": "수색 중", "coverage_pct": 42.0}]}

    monkeypatch.setattr(ships, "_get_unitower", fake_get)
    resp = client.get("/api/v1/ships/dark/cue/status")
    assert resp.status_code == 200
    assert resp.json()["cues"] == {"999000001": {"id": "M-1", "status": "수색 중", "coverage_pct": 42.0}}


def test_unitower_cue_status_unitower_down(monkeypatch):
    from backend.routers import ships

    async def down(url):
        raise OSError("connection refused")

    monkeypatch.setattr(ships, "_get_unitower", down)
    assert client.get("/api/v1/ships/dark/cue/status").status_code == 503
