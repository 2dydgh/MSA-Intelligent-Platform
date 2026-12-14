"""평가 준비 — 캐시(truth.json) 없이 처음부터: ui 기대값(dict)을 도구 정답으로 착각하지 않는다"""

import json

import pytest

from eval.analyst import run, truth


@pytest.mark.asyncio
async def test_prepare_without_cache_keeps_ui_expectations(tmp_path, monkeypatch):
    spec = {
        "vars": {},
        "questions": [
            {
                "id": "U1",
                "cat": "화면 조작",
                "q": "항로",
                "checks": [{"type": "ui", "expect": {"action": "plan_route"}}],
            }
        ],
    }
    qf = tmp_path / "q.json"
    qf.write_text(json.dumps(spec))
    monkeypatch.setattr(run, "QFILE", str(qf))
    monkeypatch.setattr(truth, "VAR", tmp_path)

    async def snap():
        return []

    monkeypatch.setattr(truth, "build_snapshot", snap)
    monkeypatch.setattr(truth, "satellites", list)
    _, _, _, exp = await run.prepare()
    assert exp["U1"]["expect"] == [{"action": "plan_route"}]


def test_rejudge_accepts_questions_added_after_cache(tmp_path, monkeypatch):
    spec = {
        "vars": {},
        "questions": [
            {
                "id": "U1",
                "cat": "화면 조작",
                "q": "항로",
                "checks": [{"type": "ui", "expect": {"action": "plan_route"}}],
            }
        ],
    }
    qf = tmp_path / "q.json"
    qf.write_text(json.dumps(spec))
    (tmp_path / "truth.json").write_text("{}")
    src = tmp_path / "src.jsonl"
    src.write_text(
        json.dumps(
            {
                "id": "U1",
                "rep": 0,
                "config": "27b",
                "ok": False,
                "checks": {},
                "text": "",
                "actions": [{"action": "plan_route"}],
                "steps": [],
                "ungrounded": [],
                "cards": [],
            }
        )
        + "\n"
    )
    monkeypatch.setattr(run, "QFILE", str(qf))
    monkeypatch.setattr(truth, "VAR", tmp_path)
    run.rejudge(str(src), str(tmp_path / "dst.jsonl"))
    assert json.loads((tmp_path / "dst.jsonl").read_text())["ok"]
