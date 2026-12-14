"""에이전트 루프 — backend/analyst/agent.py (가짜 LLM)"""

import json
from datetime import UTC, datetime

import httpx
import pytest

from backend.analyst import agent
from backend.analyst.tools import Ctx


def ctx():
    return Ctx(now=datetime(2026, 6, 18, tzinfo=UTC), vessels=[], gps=[])


def tc(name, args, i=0):
    return {
        "role": "assistant",
        "content": None,
        "tool_calls": [{"id": f"c{i}", "type": "function", "function": {"name": name, "arguments": json.dumps(args)}}],
    }


def say(text):
    return {"role": "assistant", "content": text}


class FakeLLM:
    def __init__(self, script):
        self.script, self.calls = list(script), []

    async def __call__(self, messages, tools):
        self.calls.append((list(messages), tools))
        nxt = self.script.pop(0) if self.script else say("끝")
        if isinstance(nxt, Exception):
            raise nxt
        return nxt


@pytest.mark.asyncio
async def test_loop_runs_tools_then_answers():
    llm = FakeLLM(
        [tc("resolve_place", {"name": "부산"}, 1), tc("area_around", {"place": "부산"}, 2), say("부산 앞바다예요 [r1]")]
    )
    r = await agent.run("부산 어디야", [], {}, ctx=ctx(), llm=llm)
    assert [s["tool"] for s in r["steps"]] == ["resolve_place", "area_around"] and r["text"].startswith("부산")
    assert r["stats"]["tool_calls"] == 2 and r["stats"]["llm_calls"] == 3 and r["ungrounded"] == []
    tool_msgs = [m for m in llm.calls[-1][0] if m["role"] == "tool"]
    assert len(tool_msgs) == 2 and json.loads(tool_msgs[0]["content"])["rid"] == "r1"


@pytest.mark.asyncio
async def test_bad_args_fed_back_and_counted():
    llm = FakeLLM([tc("resolve_place", {}, 1), tc("resolve_place", {"name": "부산"}, 2), say("됐어요")])
    r = await agent.run("부산", [], {}, ctx=ctx(), llm=llm)
    assert r["stats"]["bad_calls"] == 1 and [s["ok"] for s in r["steps"]] == [False, True]
    llm = FakeLLM(
        [
            {
                "role": "assistant",
                "content": None,
                "tool_calls": [
                    {"id": "x", "type": "function", "function": {"name": "resolve_place", "arguments": "{not json"}}
                ],
            },
            say("됐어요"),
        ]
    )
    r = await agent.run("부산", [], {}, ctx=ctx(), llm=llm)
    assert r["stats"]["bad_calls"] == 1


@pytest.mark.asyncio
async def test_step_cap_10():
    llm = FakeLLM([tc("resolve_place", {"name": "부산"}, i) for i in range(10)] + [say("여기까지 정리")])
    r = await agent.run("계속", [], {}, ctx=ctx(), llm=llm)
    assert (
        len(r["steps"]) == agent.MAX_STEPS == 10 and r["text"] == "여기까지 정리"
    )  # 한 번에 하나씩 부르면 단계 = 호출
    assert llm.calls[-1][1] is None  # 마지막 정리 호출엔 도구를 안 준다


@pytest.mark.asyncio
async def test_ungrounded_triggers_one_rewrite_then_marks():
    llm = FakeLLM([say("의심 선박 440999999"), say("다시 봐도 440999999")])
    r = await agent.run("수상한 배", [], {}, ctx=ctx(), llm=llm)
    assert (
        r["ungrounded"] == ["440999999"] and "보류" in r["text"] and r["stats"]["llm_calls"] == 2
    )  # 지어낸 MMSI → 보류
    llm = FakeLLM([say("의심 선박 440999999"), say("도구 결과에 의심 선박이 없어요")])
    r = await agent.run("수상한 배", [], {}, ctx=ctx(), llm=llm)
    assert r["ungrounded"] == [] and r["text"] == "도구 결과에 의심 선박이 없어요"


@pytest.mark.asyncio
async def test_llm_down_returns_partial():
    llm = FakeLLM([tc("resolve_place", {"name": "부산"}, 1), httpx.ConnectError("refused")])
    r = await agent.run("부산", [], {}, ctx=ctx(), llm=llm)
    assert "분석 모델에 연결할 수 없음" in r["text"] and "resolve_place" in r["text"] and len(r["steps"]) == 1


@pytest.mark.asyncio
async def test_history_is_last_6_turns_text_only():
    hist = [{"role": "user" if i % 2 == 0 else "assistant", "content": f"m{i}"} for i in range(20)]
    llm = FakeLLM([say("ok")])
    await agent.run("q", hist, {}, ctx=ctx(), llm=llm)
    msgs = llm.calls[0][0]
    assert [m["content"] for m in msgs if m["role"] in ("user", "assistant")][:-1] == [f"m{i}" for i in range(8, 20)]


@pytest.mark.asyncio
async def test_evidence_locates_results_for_map_chips():
    llm = FakeLLM([tc("resolve_place", {"name": "부산"}, 1), say("부산 [r1]")])
    r = await agent.run("부산", [], {}, ctx=ctx(), llm=llm)
    assert r["evidence"]["r1"]["lat"] == pytest.approx(35.05) and r["evidence"]["r1"]["label"]


@pytest.mark.asyncio
async def test_single_leading_system_message_even_with_screen_context():
    # Qwen 채팅 틀은 system 이 맨 앞 하나만 허용 — 화면 문맥을 둘째 system 으로 넣었다가 실서버가 400(System message must be at the beginning)
    llm = FakeLLM([say("ok")])
    await agent.run(
        "q",
        [{"role": "user", "content": "a"}, {"role": "system", "content": "x"}],
        {"hazard_zones_active": True},
        ctx=ctx(),
        llm=llm,
    )
    roles = [m["role"] for m in llm.calls[0][0]]
    assert (
        roles.count("system") == 1 and roles[0] == "system" and "hazard_zones_active" in llm.calls[0][0][0]["content"]
    )


@pytest.mark.asyncio
async def test_question_echoed_in_history_is_not_sent_twice():
    # chat.js 는 보내기 전에 질문을 history 에 넣는다
    llm = FakeLLM([say("ok")])
    await agent.run("부산 조우", [{"role": "user", "content": "부산 조우"}], {}, ctx=ctx(), llm=llm)
    assert [m["content"] for m in llm.calls[0][0] if m["role"] == "user"] == ["부산 조우"]


@pytest.mark.asyncio
async def test_parallel_calls_in_one_turn_count_as_one_step():
    # 실화면: get_ship·check_identity 를 셋씩 한 번에 불러 단계 10 을 다 쓰고, 요청 카드를 못 만든 채 '만들었다'고 답했다
    batch = {
        "role": "assistant",
        "content": None,
        "tool_calls": [
            {"id": f"b{i}", "type": "function", "function": {"name": "resolve_place", "arguments": '{"name": "부산"}'}}
            for i in range(3)
        ],
    }
    llm = FakeLLM([batch, batch, batch, batch, say("끝")])
    r = await agent.run("q", [], {}, ctx=ctx(), llm=llm)
    assert len(r["steps"]) == 12 and r["text"] == "끝" and r["stats"]["llm_calls"] == 5


@pytest.mark.asyncio
async def test_total_tool_calls_capped():
    batch = {
        "role": "assistant",
        "content": None,
        "tool_calls": [
            {"id": f"b{i}", "type": "function", "function": {"name": "resolve_place", "arguments": '{"name": "부산"}'}}
            for i in range(8)
        ],
    }
    llm = FakeLLM([batch] * 3 + [say("정리")])  # 8+8+4 에서 20 회 한도
    r = await agent.run("q", [], {}, ctx=ctx(), llm=llm)
    assert len(r["steps"]) == agent.MAX_TOOL_CALLS and r["text"] == "정리"


@pytest.mark.asyncio
async def test_fabricated_answer_goes_back_to_tools_then_grounds():
    # 평가(27B X1·X2): 도구 없이 MMSI 를 지어냄 → 고쳐 쓰기도 지어냄. 이제 도구를 쓸 수 있는 루프로 돌려보낸다
    llm = FakeLLM([say("의심 선박 440999999"), tc("resolve_place", {"name": "부산"}, 1), say("부산 앞바다예요 [r1]")])
    r = await agent.run("부산 의심 선박", [], {}, ctx=ctx(), llm=llm)
    assert (
        r["ungrounded"] == []
        and r["text"] == "부산 앞바다예요 [r1]"
        and [s["tool"] for s in r["steps"]] == ["resolve_place"]
    )


@pytest.mark.asyncio
async def test_answer_still_inventing_mmsi_is_withheld():
    llm = FakeLLM([say("의심 선박 440999999"), say("다시 봐도 440999999")])
    r = await agent.run("수상한 배", [], {}, ctx=ctx(), llm=llm)
    assert "440999999" not in r["text"] and "보류" in r["text"] and r["ungrounded"] == ["440999999"]


@pytest.mark.asyncio
async def test_bad_model_response_is_not_called_connection_failure():
    llm = FakeLLM([ValueError("bad json")])
    r = await agent.run("q", [], {}, ctx=ctx(), llm=llm)
    assert "응답 오류" in r["text"] and "연결할 수 없음" not in r["text"]


@pytest.mark.asyncio
async def test_replay_system_prompt_has_no_dates_from_the_future():
    llm = FakeLLM([say("ok")])
    c = Ctx(now=datetime(2026, 6, 12, tzinfo=UTC), vessels=[], gps=[], replay=True)
    await agent.run("q", [], {}, ctx=c, llm=llm)
    sys = llm.calls[0][0][0]["content"]
    assert "재생 모드" in sys and "06-17" not in sys and "06-14" not in sys
    llm = FakeLLM([say("ok")])
    await agent.run("q", [], {}, ctx=ctx(), llm=llm)
    assert "재생 모드" not in llm.calls[0][0][0]["content"]


@pytest.mark.asyncio
async def test_run_marks_failure():
    r = await agent.run("q", [], {}, ctx=ctx(), llm=FakeLLM([KeyError("choices")]))
    assert r["failed"] is True
    r = await agent.run("q", [], {}, ctx=ctx(), llm=FakeLLM([say("ok")]))
    assert r["failed"] is False


@pytest.mark.asyncio
async def test_context_reaches_screen_tools():
    llm = FakeLLM([tc("set_roll_camera", {"view": "stern"}, 1), say("선미 시점으로 바꿨어요")])
    r = await agent.run("선미에서 보여 줘", [], {"roll_viewer": {"mmsi": 1}}, ctx=ctx(), llm=llm)
    assert r["steps"][0]["ok"] and r["actions"][-1]["action"] == "set_roll_camera"


def test_system_prompt_has_screen_rules():
    assert (
        "분석 질문에 화면을 바꾸지 않는다" in agent.SYSTEM
        and "open_roll_viewer 를 먼저" in agent.SYSTEM
        and "직전" in agent.SYSTEM
    )


@pytest.mark.asyncio
async def test_claimed_screen_action_without_tool_is_sent_back():
    # 2026-12-14 시연: 앞 대화를 흉내 내 도구 없이 '전복 시뮬레이션을 시작했습니다' — 화면은 그대로였다
    c = ctx()
    c.screen = {}
    llm = FakeLLM([say("SC CITRINE 전복 시뮬레이션을 시작했습니다."), say("어느 배를 전복할까요?")])
    r = await agent.run("전복시켜 봐", [], {}, ctx=c, llm=llm)
    assert len(llm.calls) == 2 and "도구를 부르지 않았" in llm.calls[1][0][-1]["content"]
    assert r["text"] == "어느 배를 전복할까요?"


@pytest.mark.asyncio
async def test_plain_answer_without_tool_is_not_sent_back():
    llm = FakeLLM([say("어느 배를 볼까요?")])
    r = await agent.run("횡요각 보여 줘", [], {}, ctx=ctx(), llm=llm)
    assert len(llm.calls) == 1 and r["text"] == "어느 배를 볼까요?"
