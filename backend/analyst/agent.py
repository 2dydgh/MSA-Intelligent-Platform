"""해양 분석 에이전트 — 반응형 루프(도구 호출 → 결과 → 다음) + 근거 검사.

LLM 은 사내망 OpenAI 호환 서버(기본 사내 Qwen3.6-27B). 단계 10 · 도구 20 · 전체 120 s · 호출 하나 60 s. 대화 기억은 직전 6 턴(글만).
최종 답의 MMSI·시각·숫자가 도구 결과에 없으면 도구를 쓸 수 있는 루프로 한 번 돌려보내고, 그래도 지어낸 MMSI 가 남으면 답을 보류, 다른 값은 '근거 없음'을 단다.
"""

import asyncio
import json
import os
import re
import time
from datetime import UTC, datetime

import httpx

from . import tools
from .grounding import ungrounded
from .tools import Ctx

MAX_STEPS = 10  # 도구를 부르는 LLM 차례 수(한 차례에 여러 도구를 함께 불러도 한 단계)
MAX_TOOL_CALLS = 20  # 도구 호출 총수
TOTAL_S = 120  # 평가: 27B 응답 95% 53 s, 30 s 호출 한도에서 시간 초과 5/105
CALL_S = 60
HISTORY_TURNS = 6
TOOL_RESULT_CHARS = 6000
LLM_URL = os.getenv("ANALYST_LLM_URL", "")  # 사내 서버 주소는 .env 에만 둔다(공개 저장소)
LLM_MODEL = os.getenv("ANALYST_LLM_MODEL", "Qwen/Qwen3.6-27B")

SYSTEM = """당신은 해양 상황인식(MDA) 정보 분석 보조입니다. 도구로 실제 AIS 기록·실시간 선박·위성 궤도를 조회해 답합니다.
규칙
- 좌표를 직접 지어내지 말 것. 지명은 resolve_place, 해역은 area_around 로 구한다.
- 숫자·MMSI·시각은 도구 결과에 있는 것만 쓴다. 주장마다 근거 결과 id 를 [r3] 처럼 단다.
- 조우·배회·AIS 끊김은 '의심 지표'다. 불법 환적·불법 조업으로 단정하지 않는다.
- UniTower 수색은 request_unitower_search 를 불러야 카드가 생긴다(사용자가 누른다). 부르지 않았으면 만들었다고 말하지 않는다.
- 화면 조작(횡요각·항로·위험 구역·선박 거르기)은 사용자가 보여 달라거나 바꿔 달라고 할 때만 한다. 분석 질문에 화면을 바꾸지 않는다.
- 횡요각 시나리오·카메라·전복은 횡요각 화면이 열려 있어야 한다. 닫혀 있고 사용자가 배를 말했으면 open_roll_viewer 를 먼저 부른다. 말하지 않았으면 그 도구를 바로 부른다 — 지도에서 고른 배나 직전에 본 횡요각 배가 있으면 도구가 그 배를 먼저 열고(opened_first), 없으면 어느 배인지 묻는다. 도구가 거절하면 적용했다고 말하지 않는다.
- 답은 마크다운 글만. HTML·버튼을 쓰지 않는다(화면에 그대로 보이지 않는다).
- 같은 정보를 여러 배에 대해 볼 땐 한 차례에 도구를 함께 부른다. 지금 떠 있지 않은 배는 get_ship 대신 track_history 로.
- 도구가 오류를 돌려주면 이유를 읽고 인자를 고쳐 다시 시도하거나, 범위를 줄이거나, 사용자에게 묻는다.
- 답 형식: 결론 먼저 → 의심 지표 목록(무엇·언제·어디·근거) → 한계. 한국어로 간결하게. 시각은 UTC 로 쓰고 'UTC' 를 붙인다.
데이터 한계
{limits}
- 기록 간격은 배마다 대개 2분 안팎(짧게 30초). 수신 범위 밖이면 끊김으로 보인다.
지금 시각: {now} UTC"""


_LIMITS_LIVE = """- AIS 이력은 2026-06-02, 06-10–12, 06-14–19 에만 촘촘하다(그 밖은 대부분 비어 있음). 일부 날(예: 06-15·16 의 09–23 UTC)은 수집이 끊겨 있다 — find_ais_gaps 결과의 feed_outages 를 보고 말한다(06-17 은 하루 종일 있음)."""
_LIMITS_REPLAY = "- 재생 모드: 지금 시각 이후 기록은 없다. 일부 시간대는 수집이 끊겨 있다 — find_ais_gaps 결과의 feed_outages 를 보고 말한다."


class OpenAIChat:
    """OpenAI 호환 /chat/completions — 생각하기 모드 끔(켜면 도구 호출 없이 끝나는 것을 확인함)"""

    def __init__(self, url: str = LLM_URL, model: str = LLM_MODEL, extra: dict | None = None):
        self.url, self.model = url.rstrip("/"), model
        self.extra = extra if extra is not None else {"chat_template_kwargs": {"enable_thinking": False}}

    async def __call__(self, messages: list[dict], tool_schemas: list[dict] | None) -> dict:
        body = {"model": self.model, "messages": messages, "temperature": 0, "max_tokens": 1500, **self.extra}
        if tool_schemas:
            body["tools"], body["tool_choice"] = tool_schemas, "auto"
        async with httpx.AsyncClient(timeout=CALL_S) as c:
            r = await c.post(f"{self.url}/chat/completions", json=body)
            r.raise_for_status()
            return r.json()["choices"][0]["message"]


# 화면을 바꿨다는 완료 표현 — 이번 차례에 도구를 하나도 안 불렀는데 이 말이 나오면 거짓이다
_CLAIMED = re.compile(r"(시작|전환|변경|적용|표시|재생|실행)(했|되었|됐)|열었|켰습니다|껐습니다|그렸|바꿨")


def _context_line(context: dict) -> str | None:
    if not context:
        return None
    return "지금 화면 상태(참고): " + json.dumps(context, ensure_ascii=False)[:1500]


def _partial(steps: list[dict], why: str) -> str:
    done = ", ".join(f"{s['tool']}({'성공' if s['ok'] else '실패'})" for s in steps) or "없음"
    return f"{why} — 지금까지 한 일: {done}"


def _locate(r: dict) -> dict | None:
    """근거 칩을 눌렀을 때 지도로 갈 곳 — 결과의 첫 위치"""
    d = r.get("data") if r.get("ok") else None
    if not isinstance(d, dict):
        return None
    for x in [d, *(d.get("events") or []), *(d.get("ships") or []), *(d.get("passes") or [])]:
        lat, lon = x.get("lat", x.get("lost_lat")), x.get("lon", x.get("lng", x.get("lost_lon")))
        if isinstance(lat, (int, float)) and isinstance(lon, (int, float)):
            return {"lat": lat, "lon": lon, "label": str(x.get("name") or x.get("mmsi") or x.get("a") or r["tool"])}
    return None


def _mark(text: str, bad: list[str]) -> str:
    """근거 없는 값 뒤에 '(근거 없음)'. 검사기는 공백·천 단위 쉼표를 지운 꼴(87.4km·1574척)을 돌려주므로 원문 꼴(87.4 km·1,574 척)도 찾고,
    더 긴 수의 끝('12시간' 안의 '2시간')은 건드리지 않는다"""
    for b in dict.fromkeys(bad):
        m = re.fullmatch(r"(\d+)(\.\d+)?(.*)", b, re.DOTALL)
        if m:
            pat = ",?".join(m.group(1)) + re.escape(m.group(2) or "") + r"\s*" + re.escape(m.group(3).strip())
        else:
            pat = re.escape(b)
        text = re.sub(rf"(?<![\d.,])({pat})", r"\1(근거 없음)", text)
    return text


async def run(question: str, history: list, context: dict, *, ctx: Ctx | None = None, llm=None) -> dict:
    ctx = ctx or Ctx(now=datetime.now(UTC))
    ctx.screen = context or {}  # 화면 상태 — 횡요각 도구가 열림 여부를 본다
    llm = llm or OpenAIChat()
    t0 = time.monotonic()
    sys_text = SYSTEM.format(
        now=ctx.now.strftime("%Y-%m-%d %H:%M"), limits=_LIMITS_REPLAY if ctx.replay else _LIMITS_LIVE
    )
    if c := _context_line(context):  # system 은 맨 앞 하나만(Qwen 채팅 틀) — 화면 문맥도 여기에
        sys_text += "\n" + c
    msgs = [{"role": "system", "content": sys_text}]
    hist = [h for h in (history or []) if h.get("role") in ("user", "assistant")]
    if (
        hist and hist[-1]["role"] == "user" and str(hist[-1].get("content")) == question
    ):  # 화면이 질문을 history 에도 넣어 보낸다
        hist = hist[:-1]
    msgs += [{"role": h["role"], "content": str(h.get("content", ""))} for h in hist[-2 * HISTORY_TURNS :]]
    msgs.append({"role": "user", "content": question})
    steps, stats = [], {"llm_calls": 0, "tool_calls": 0, "bad_calls": 0}

    async def ask(with_tools: bool):
        stats["llm_calls"] += 1
        return await llm(msgs, tools.openai_schemas(ctx.ui and not ctx.replay) if with_tools else None)

    rounds = 0

    async def answer() -> str:
        """도구 차례를 돌려 최종 글을 얻는다(차례·호출 수는 다시 물을 때도 이어서 센다)"""
        nonlocal rounds
        while True:
            if rounds >= MAX_STEPS or len(steps) >= MAX_TOOL_CALLS or time.monotonic() - t0 > TOTAL_S:
                msgs.append(
                    {
                        "role": "user",
                        "content": "단계·시간 한도에 닿았습니다. 지금까지의 도구 결과만으로 정리해 답하세요. "
                        "부르지 못한 도구(예: 요청 카드)는 했다고 말하지 말고 '하지 못함'으로 적으세요.",
                    }
                )
                return (await ask(False)).get("content") or _partial(steps, "단계·시간 한도")
            m = await ask(True)
            calls = m.get("tool_calls") or []
            if not calls:
                return m.get("content") or ""
            msgs.append({"role": "assistant", "content": m.get("content"), "tool_calls": calls})
            rounds += 1
            for c in calls:
                name = c["function"]["name"]
                s0 = time.monotonic()
                try:
                    args = json.loads(c["function"].get("arguments") or "{}")
                    r = await tools.call(ctx, name, args)
                except json.JSONDecodeError:
                    args, r = None, {"rid": None, "ok": False, "error": "인자가 JSON 이 아닙니다", "bad_args": True}
                stats["tool_calls"] += 1
                stats["bad_calls"] += bool(r.get("bad_args"))
                steps.append(
                    {
                        "tool": name,
                        "args": args,
                        "rid": r["rid"],
                        "ok": r["ok"],
                        "ms": round((time.monotonic() - s0) * 1000),
                    }
                )
                msgs.append(
                    {
                        "role": "tool",
                        "tool_call_id": c.get("id"),
                        "content": json.dumps(r, ensure_ascii=False)[:TOOL_RESULT_CHARS],
                    }
                )
                if len(steps) >= MAX_TOOL_CALLS:
                    break

    failed = False  # 모델 연결·형식·시간 실패 — 감시 루프가 문구 대신 이걸 본다
    try:
        async with asyncio.timeout(
            TOTAL_S
        ):  # 차례마다 보는 것만으론 한 차례(LLM 60 s + 도구 여러 개)가 한도를 넘는다 — 전체를 묶는다
            text = await answer()
            if not steps and _CLAIMED.search(text):  # 도구 없이 '했다' — 앞 대화를 흉내 낸 거짓 완료(2026-12-14 시연)
                msgs.append({"role": "assistant", "content": text})
                msgs.append(
                    {
                        "role": "user",
                        "content": "이번 차례에 도구를 부르지 않았습니다. 화면을 바꾸거나 실행했다고 말하려면 그 도구를 불러야 합니다. "
                        "필요하면 지금 부르고, 부를 수 없으면 하지 않았다고 답하세요.",
                    }
                )
                text = await answer()
            bad = ungrounded(text, ctx, question)
            if (
                bad
            ):  # 한 번 더 — 도구를 쓸 수 있는 루프로 돌려보낸다(도구 없이 지어낸 답이 고쳐 쓰기만으로는 안 고쳐졌다)
                msgs.append({"role": "assistant", "content": text})
                msgs.append(
                    {
                        "role": "user",
                        "content": f"다음 값은 이번 도구 결과에 없습니다: {', '.join(bad)}. "
                        "필요하면 도구를 불러 확인하고, 도구 결과에 있는 값만으로 다시 답하세요.",
                    }
                )
                text = await answer()
                bad = ungrounded(text, ctx, question)
        made_up = [b for b in bad if re.fullmatch(r"\d{9}", b)]
        if made_up:  # 지어낸 선박 번호는 표시만 해서 내보내지 않는다 — 답을 보류
            text = (
                "근거가 확인되지 않은 선박 번호(MMSI)가 들어간 답이라 보류합니다(번호는 보이지 않게 함). "
                "해역·기간을 구체적으로 다시 물어봐 주세요. " + _partial(steps, "진행")
            )
        else:
            text = _mark(text, bad)
    except TimeoutError:
        text, bad, failed = _partial(steps, f"전체 시간 한도({TOTAL_S} s)"), [], True
    except httpx.HTTPError as e:
        text, bad, failed = _partial(steps, f"분석 모델에 연결할 수 없음({type(e).__name__})"), [], True
    except (KeyError, ValueError, TypeError) as e:
        text, bad, failed = _partial(steps, f"분석 모델 응답 오류({type(e).__name__})"), [], True
    stats["ms"] = round((time.monotonic() - t0) * 1000)
    evidence = {rid: loc for rid, r in ctx.results.items() if (loc := _locate(r))}
    return {
        "text": text,
        "actions": ctx.actions,
        "cards": ctx.cards,
        "steps": steps,
        "ungrounded": bad,
        "evidence": evidence,
        "stats": stats,
        "failed": failed,
    }
