"""채팅 라우터 전환 — ASSISTANT=analyst|legacy"""

from datetime import UTC

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.routers import chat


def client():
    app = FastAPI()
    app.include_router(chat.router, prefix="/api/v1")
    return TestClient(app)


def test_analyst_result_fields_reach_client(monkeypatch):
    async def fake_run(q, history, context, **kw):
        return {
            "text": "답 [r1]",
            "actions": [{"action": "fly_to", "lat": 1, "lon": 2}],
            "cards": [{"kind": "unitower_cue"}],
            "steps": [{"tool": "resolve_place", "ok": True, "rid": "r1", "ms": 3}],
            "ungrounded": [],
            "evidence": {"r1": {"lat": 35.0, "lon": 129.0, "label": "부산"}},
            "stats": {"ms": 10},
        }

    monkeypatch.setattr(chat, "ASSISTANT", "analyst")
    monkeypatch.setattr(chat.analyst_agent, "run", fake_run)
    d = client().post("/api/v1/chat", json={"message": "부산"}).json()
    assert d["text"] == "답 [r1]" and d["cards"] == [{"kind": "unitower_cue"}] and d["steps"][0]["rid"] == "r1"
    assert d["evidence"]["r1"]["lat"] == 35.0 and d["stats"]["ms"] == 10


def test_legacy_still_available(monkeypatch):
    async def fake_chat(m, h, c):
        return {"text": "옛 답", "actions": []}

    monkeypatch.setattr(chat, "ASSISTANT", "legacy")
    monkeypatch.setattr(chat.llm_agent, "chat", fake_chat)
    d = client().post("/api/v1/chat", json={"message": "x"}).json()
    assert d["text"] == "옛 답" and d["steps"] == []


def test_watch_report_context_runs_at_replay_clock(monkeypatch):
    from datetime import datetime

    seen = {}

    async def fake_run(q, history, context, *, ctx=None, **kw):
        seen["ctx"] = ctx
        return {"text": "ok", "actions": []}

    monkeypatch.setattr(chat, "ASSISTANT", "analyst")
    monkeypatch.setattr(chat.analyst_agent, "run", fake_run)
    client().post(
        "/api/v1/chat", json={"message": "더", "context": {"watch_report": {"replay_now": "2026-06-16T03:00Z"}}}
    )
    assert seen["ctx"].replay is True and seen["ctx"].now == datetime(2026, 6, 16, 3, tzinfo=UTC)
    client().post("/api/v1/chat", json={"message": "보통"})
    assert seen["ctx"] is None  # 평소엔 실시간


def test_replay_chat_drops_live_screen_context(monkeypatch):
    seen = {}

    async def fake_run(q, history, context, *, ctx=None, **kw):
        seen.update(context=context, history=history)
        return {"text": "ok", "actions": []}

    monkeypatch.setattr(chat, "ASSISTANT", "legacy")  # 재생 조사는 기존 어시스턴트 설정이어도 분석 에이전트로
    monkeypatch.setattr(chat.analyst_agent, "run", fake_run)
    wr = {"replay_now": "2026-06-16T03:00Z", "id": "w1"}
    client().post("/api/v1/chat", json={"message": "더", "context": {"watch_report": wr, "selected_ship": {"mmsi": 1}}})
    assert seen["context"] == {"watch_report": wr}
