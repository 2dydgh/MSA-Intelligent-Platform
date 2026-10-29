"""ml.available — AI 모델이 꺼졌거나 판정이 낡았을 때를 '위험 없음'과 구분한다."""

import time

import pytest
from fastapi.testclient import TestClient

from backend.main import app
from backend.services import collision_analyzer

client = TestClient(app)

SHIP = {"mmsi": 1, "name": "A", "type": "cargo", "lat": 34.0, "lng": 129.0, "sog": 10.0, "cog": 90.0, "country": "KR"}
PAIR = {
    "ship_a": SHIP,
    "ship_b": {**SHIP, "mmsi": 2, "name": "B", "cog": 270.0},
    "current_dist_nm": 0.3,
    "tcpa_min": 2.0,
    "dcpa_nm": 0.1,
}


def _fake_model(result):
    async def fake(pairs):
        return result

    return fake


def test_ml_unavailable_before_first_success(monkeypatch):
    monkeypatch.setattr(collision_analyzer, "_ml_last_ok", 0.0)
    assert collision_analyzer.get_ml_available() is False


@pytest.mark.asyncio
async def test_ml_available_after_model_answers(monkeypatch):
    monkeypatch.setattr(collision_analyzer, "_ml_last_ok", 0.0)
    monkeypatch.setattr(collision_analyzer, "_call_ml_model", _fake_model([0, 2]))
    await collision_analyzer.analyze_ml_risks([PAIR, PAIR])
    assert collision_analyzer.get_ml_available() is True


@pytest.mark.asyncio
async def test_ml_unavailable_when_model_fails(monkeypatch):
    monkeypatch.setattr(collision_analyzer, "_ml_last_ok", time.time() - 61)
    monkeypatch.setattr(collision_analyzer, "_call_ml_model", _fake_model([]))
    await collision_analyzer.analyze_ml_risks([PAIR])
    assert collision_analyzer.get_ml_available() is False


def test_ml_stale_after_60s(monkeypatch):
    monkeypatch.setattr(collision_analyzer, "_ml_last_ok", 1000.0)
    assert collision_analyzer.get_ml_available(now=1059.0) is True
    assert collision_analyzer.get_ml_available(now=1061.0) is False


@pytest.mark.asyncio
async def test_empty_pairs_counts_as_ok(monkeypatch):
    monkeypatch.setattr(collision_analyzer, "_ml_last_ok", 0.0)
    assert await collision_analyzer.analyze_ml_risks([]) == []
    assert collision_analyzer.get_ml_available() is True


def test_risks_endpoint_reports_ml_available():
    body = client.get("/api/v1/collision/risks").json()
    assert body["ml"]["available"] is collision_analyzer.get_ml_available()


@pytest.mark.asyncio
async def test_ml_unavailable_right_after_a_failed_call(monkeypatch):
    """직전 성공(방금 전)이 있어도 이번 호출이 실패하면 곧바로 꺼짐 — 빈 목록이 '위험 없음'으로 보이면 안 된다."""
    monkeypatch.setattr(collision_analyzer, "_ml_last_ok", time.time())
    monkeypatch.setattr(collision_analyzer, "_call_ml_model", _fake_model([]))
    await collision_analyzer.analyze_ml_risks([PAIR])
    assert collision_analyzer.get_ml_available() is False


@pytest.mark.asyncio
async def test_ml_available_again_after_recovery(monkeypatch):
    monkeypatch.setattr(collision_analyzer, "_ml_last_ok", time.time())
    monkeypatch.setattr(collision_analyzer, "_call_ml_model", _fake_model([]))
    await collision_analyzer.analyze_ml_risks([PAIR])
    monkeypatch.setattr(collision_analyzer, "_call_ml_model", _fake_model([1]))
    await collision_analyzer.analyze_ml_risks([PAIR])
    assert collision_analyzer.get_ml_available() is True
