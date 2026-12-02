"""Chat API endpoint for LLM agent interaction."""

import logging

from fastapi import APIRouter
from pydantic import BaseModel

from backend.analyst import agent as analyst_agent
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


@router.post("/chat", response_model=ChatResponse)
async def post_chat(req: ChatRequest):
    """Process a chat message through the maritime LLM agent."""
    try:
        if ASSISTANT == "analyst":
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
