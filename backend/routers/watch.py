"""감시 재생 API — 서버 안 Watch 하나. 프론트(static/js/watch-panel.js)가 2–3 초마다 state 를 폴링한다."""
from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from backend.analyst.watch import Watch

router = APIRouter(tags=["watch"])
DEFAULT_FROM = datetime(2026, 6, 10, tzinfo=timezone.utc)   # 이력이 촘촘한 첫 날(스펙)
_WATCH: Watch | None = None


def get_watch() -> Watch:
    global _WATCH
    if _WATCH is None:   # 처음 쓸 때 만든다 — 판단 DB(var/watch/) 를 서버 기동만으로 만들지 않게
        _WATCH = Watch()
    return _WATCH


async def stop_watch():
    if _WATCH is not None:
        await _WATCH.stop()


class StartReq(BaseModel):
    from_: datetime | None = Field(None, alias="from")
    speed_s: float | None = Field(None, gt=0, le=60)


class DecisionReq(BaseModel):
    decision: Literal["confirm", "dismiss"]


@router.post("/watch/start")
async def start(req: StartReq, w: Watch = Depends(get_watch)):
    t = req.from_ or DEFAULT_FROM
    await w.start(t if t.tzinfo else t.replace(tzinfo=timezone.utc), req.speed_s)
    return w.snapshot()


@router.post("/watch/stop")
async def stop(w: Watch = Depends(get_watch)):
    await w.stop()
    return w.snapshot()


@router.get("/watch/state")
async def state(w: Watch = Depends(get_watch)):
    return w.snapshot()


@router.post("/watch/reports/{rid}/decision")
async def decide(rid: str, req: DecisionReq, w: Watch = Depends(get_watch)):
    try:
        w.decide(rid, req.decision)
    except KeyError:
        raise HTTPException(404, f"열린 보고가 아님: {rid}")
    return w.snapshot()
