import asyncio
import logging

import httpx
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from .. import config
from ..database import get_db_pool
from ..services import dark_replay
from ..services.ais_stream import get_ais_vessels, get_dark_vessels

router = APIRouter(tags=["ships"])
logger = logging.getLogger(__name__)


@router.get("/ships")
async def get_ships():
    try:
        # Off-loop: the global snapshot iterates ~30k vessels under a lock
        ships = await asyncio.to_thread(get_ais_vessels)
        return {"ships": ships, "total_tracked": len(ships)}
    except Exception as e:
        logger.error(f"Error serving ships API: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/ships/dark")
async def get_dark_ships(replay: bool = False):
    if replay:   # 과거 AIS 끊김 사건 재생(시험·시연용) — DB 없으면 503, 실시간 경로는 그대로
        pool = get_db_pool()
        if not pool:
            raise HTTPException(status_code=503, detail="Database not initialized")
        try:
            return await asyncio.wait_for(dark_replay.replay(pool), timeout=60)
        except Exception as e:
            logger.error(f"Error serving dark replay: {e}")
            raise HTTPException(status_code=503, detail="재생 자료를 읽지 못함")
    try:
        dark_ships = get_dark_vessels()
        return {"dark_ships": dark_ships, "total": len(dark_ships)}
    except Exception as e:
        logger.error(f"Error serving dark ships API: {e}")
        raise HTTPException(status_code=500, detail=str(e))


class DarkCue(BaseModel):
    """다크쉽 목록 한 줄(마지막 위치·끊길 때 침로·속력·끊긴 지 몇 분)"""
    mmsi: int
    name: str = ""
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)
    sog: float = Field(ge=0, le=60)          # 노트
    cog: float = 0.0
    minutes_dark: float = Field(ge=0, le=720)


async def _post_unitower(url: str, payload: dict) -> tuple[int, dict]:
    async with httpx.AsyncClient(timeout=5) as c:
        r = await c.post(url, json=payload)
        return r.status_code, r.json()


async def _get_unitower(url: str) -> dict:
    async with httpx.AsyncClient(timeout=3) as c:
        r = await c.get(url)
        r.raise_for_status()
        return r.json()


@router.get("/ships/dark/cue/status")
async def dark_cue_status():
    """UniTower 로 보낸 단서가 어디까지 갔는지(대기·계획·수색 중·발견·인계·종료) — MMSI → 상태"""
    try:
        body = await _get_unitower(config.UNITOWER_URL.rstrip("/") + "/api/cues")
    except (OSError, httpx.HTTPError, ValueError) as e:
        raise HTTPException(status_code=503, detail="UniTower 에 닿지 않음") from e
    return {"cues": {c["ref"]: {k: c[k] for k in ("id", "status", "coverage_pct")} for c in body.get("cues", []) if c.get("ref")}}


@router.post("/ships/dark/cue")
async def send_dark_cue(cue: DarkCue):
    """다크쉽 → UniTower 수색 요청. UniTower 단서 형식(m/s·도)으로 바꿔 보낸다 — 임무 시작은 UniTower 운용자가"""
    speed = cue.sog * 0.514444
    payload = {"ref": str(cue.mmsi), "name": cue.name[:40], "lat": cue.lat, "lon": cue.lng, "lost_min_ago": cue.minutes_dark,
               "course_deg": cue.cog % 360, "speed_mps": round(speed, 3),
               "max_speed_mps": round(speed * 1.5, 3)}   # ponytail: 최고 속력은 마지막 속력의 1.5배로 어림 — 선종별 값이 있으면 그걸로
    try:
        status, body = await _post_unitower(config.UNITOWER_URL.rstrip("/") + "/api/cues", payload)
    except (OSError, httpx.HTTPError) as e:
        logger.warning(f"UniTower cue failed: {e}")
        raise HTTPException(status_code=503, detail="UniTower 에 닿지 않음 — UniTower(게이트웨이 :12083)가 켜져 있는지 확인") from e
    if status != 200 or not body.get("ok"):
        raise HTTPException(status_code=400, detail=f"UniTower 가 거절: {body.get('error', status)}")
    return body
