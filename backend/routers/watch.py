"""감시 API — 6월 재생(Watch)과 실시간(LiveWatch) 중 한 번에 하나만 돈다. 프론트(static/js/watch-panel.js)가 2–3 초마다 state 를 폴링한다.
보고 번호가 L 로 시작하면 실시간, w 면 재생 보고."""
from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from backend.analyst.live_watch import LiveWatch
from backend.analyst.watch import Watch

router = APIRouter(tags=["watch"])
DEFAULT_FROM = datetime(2026, 6, 10, tzinfo=timezone.utc)   # 이력이 촘촘한 첫 날(스펙)
_WATCH: Watch | None = None
_LIVE: LiveWatch | None = None
_MODE: Literal["live", "replay"] = "replay"   # state·stop 이 가리키는 모드(마지막으로 시작한 것)


def get_watch() -> Watch:
    global _WATCH
    if _WATCH is None:   # 처음 쓸 때 만든다 — 판단 DB(var/watch/) 를 서버 기동만으로 만들지 않게
        _WATCH = Watch()
    return _WATCH


def get_live() -> LiveWatch:
    global _LIVE
    if _LIVE is None:
        _LIVE = LiveWatch()
    return _LIVE


async def stop_watch():
    for w in (_WATCH, _LIVE):
        if w is not None:
            await w.stop()


def _snap(mode: str, w: Watch, lw: LiveWatch) -> dict:
    return lw.snapshot() if mode == "live" else {"mode": "replay", **w.snapshot()}


class StartReq(BaseModel):
    mode: Literal["live", "replay"] = "replay"
    from_: datetime | None = Field(None, alias="from")
    speed_s: float | None = Field(None, gt=0, le=60)


class DecisionReq(BaseModel):
    decision: Literal["confirm", "dismiss"]


@router.post("/watch/start")
async def start(req: StartReq, w: Watch = Depends(get_watch), lw: LiveWatch = Depends(get_live)):
    global _MODE
    if req.mode == "live":
        await w.stop()      # 한 번에 한 모드 — 재생을 멈추고(보고는 메모리에 남음) 실시간으로
        await lw.start()
    else:
        await lw.stop()     # 실시간 보고는 DB 에 남아 실시간을 다시 켜면 돌아온다
        t = req.from_ or DEFAULT_FROM
        await w.start(t if t.tzinfo else t.replace(tzinfo=timezone.utc), req.speed_s)
    _MODE = req.mode
    return _snap(_MODE, w, lw)


@router.post("/watch/stop")
async def stop(w: Watch = Depends(get_watch), lw: LiveWatch = Depends(get_live)):
    await (lw if _MODE == "live" else w).stop()
    return _snap(_MODE, w, lw)


@router.get("/watch/state")
async def state(mode: Literal["live", "replay"] | None = None, w: Watch = Depends(get_watch), lw: LiveWatch = Depends(get_live)):
    if (mode or _MODE) == "live":
        await lw.ensure_loaded()   # 서버 재시작 뒤 감시를 안 켜도 밤사이 보고가 보이게
    return _snap(mode or _MODE, w, lw)   # mode 로 다른 모드를 들여다봐도 돌고 있는 모드는 그대로


@router.post("/watch/reports/{rid}/decision")
async def decide(rid: str, req: DecisionReq, w: Watch = Depends(get_watch), lw: LiveWatch = Depends(get_live)):
    live = rid.startswith("L")
    try:
        if live:
            await lw.ensure_loaded()
            await lw.decide(rid, req.decision)
        else:
            w.decide(rid, req.decision)
    except KeyError:
        raise HTTPException(404, f"열린 보고가 아님: {rid}")
    return _snap("live" if live else "replay", w, lw)


async def autostart_live():
    """WATCH_LIVE_AUTOSTART=true 면 서버 기동 때 실시간 감시를 켠다(lifespan)"""
    global _MODE
    _MODE = "live"
    await get_live().start()
