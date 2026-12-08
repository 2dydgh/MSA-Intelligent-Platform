"""Chat API endpoint for LLM agent interaction."""

import logging
from datetime import datetime, timezone

from fastapi import APIRouter
from pydantic import BaseModel

from backend.analyst import agent as analyst_agent
from backend.analyst.tools import Ctx
from backend.config_llm import ASSISTANT
from backend.services import llm_agent

router = APIRouter(tags=["chat"])
logger = logging.getLogger(__name__)


class ChatRequest(BaseModel):
    message: str
    history: list = []
    context: dict = {}


class ChatResponse(BaseModel):
    text: str
    actions: list = []
    plan: dict | None = None  # present on planned (multi-step) turns
    # 분석 에이전트(ASSISTANT=analyst): 단계 기록·요청 카드·근거 없음 표시·근거 위치·통계
    steps: list = []
    cards: list = []
    ungrounded: list = []
    evidence: dict = {}
    stats: dict = {}


def _replay_ctx(context: dict) -> Ctx | None:
    """감시 보고에서 '더 조사'로 온 챗은 그 보고의 재생 시각 기준(미래·실시간 금지). 평소엔 None(실시간)."""
    t = ((context or {}).get("watch_report") or {}).get("replay_now")
    if not t:
        return None
    now = datetime.fromisoformat(str(t).replace("Z", "+00:00"))
    return Ctx(now=now if now.tzinfo else now.replace(tzinfo=timezone.utc), replay=True)


@router.post("/chat", response_model=ChatResponse)
async def post_chat(req: ChatRequest):
    """Process a chat message through the maritime LLM agent."""
    try:
        replay = _replay_ctx(req.context)
        if replay is not None:   # 재생 조사는 실시간 화면 문맥(고른 배·항로 등)을 싣지 않는다 — 미래·현재 누출 금지
            result = await analyst_agent.run(req.message, req.history, {"watch_report": req.context["watch_report"]}, ctx=replay)
        elif ASSISTANT == "analyst":
            result = await analyst_agent.run(req.message, req.history, req.context)
        else:
            result = await llm_agent.chat(req.message, req.history, req.context)
    except Exception:
        logger.exception("LLM agent chat() failed")
        return ChatResponse(
            text="죄송합니다. 지금은 응답을 생성할 수 없습니다. 잠시 후 다시 시도해 주세요.",
            actions=[],
            plan=None,
        )
    return ChatResponse(
        text=result["text"],
        actions=result["actions"],
        plan=result.get("plan"),
        **{k: result[k] for k in ("steps", "cards", "ungrounded", "evidence", "stats") if k in result},
    )
