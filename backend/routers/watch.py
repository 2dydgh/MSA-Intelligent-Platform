"""감시 API — 6월 재생(Watch)과 실시간(LiveWatch) 중 한 번에 하나만 돈다. 프론트(static/js/watch-panel.js)가 2–3 초마다 state 를 폴링한다.
보고 번호가 L 로 시작하면 실시간, C 면 실시간 충돌 위험(부산 관제 해역), w 면 재생 보고."""

from datetime import UTC, datetime
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from backend.analyst.cases import case_from_report
from backend.analyst.collision_watch import CollisionWatch
from backend.analyst.evidence import PAD_MIN, _epoch
from backend.analyst.live_watch import LiveWatch
from backend.analyst.watch import Watch, default_track

router = APIRouter(tags=["watch"])
DEFAULT_FROM = datetime(2026, 6, 10, tzinfo=UTC)  # 이력이 촘촘한 첫 날(스펙)
_WATCH: Watch | None = None
_LIVE: LiveWatch | None = None
_COLLISION: CollisionWatch | None = None
_MODE: Literal["live", "replay"] = "replay"  # state·stop 이 가리키는 모드(마지막으로 시작한 것)


def get_watch() -> Watch:
    global _WATCH
    if _WATCH is None:  # 처음 쓸 때 만든다 — 판단 DB(var/watch/) 를 서버 기동만으로 만들지 않게
        _WATCH = Watch()
    return _WATCH


def get_collision() -> CollisionWatch:
    global _COLLISION
    if _COLLISION is None:  # 기준·정원은 6주 채점(python -m backend.vts.backtest)으로 고른 값
        from backend import config
        from backend.vts.alarms import Rule

        _COLLISION = CollisionWatch(rule=Rule(config.VTS_RULE_K, config.VTS_RULE_TCPA), budget=config.VTS_BUDGET)
    return _COLLISION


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
    return (
        {**lw.snapshot(), "collision": get_collision().snapshot()}
        if mode == "live"
        else {"mode": "replay", **w.snapshot()}
    )


class StartReq(BaseModel):
    mode: Literal["live", "replay"] = "replay"
    from_: datetime | None = Field(None, alias="from")
    speed_s: float | None = Field(None, gt=0, le=60)


class DecisionReq(BaseModel):
    decision: Literal["confirm", "dismiss", "undo"]  # undo — 실시간 보고만


@router.post("/watch/start")
async def start(req: StartReq, w: Watch = Depends(get_watch), lw: LiveWatch = Depends(get_live)):
    global _MODE
    if req.mode == "live":
        await w.stop()  # 한 번에 한 모드 — 재생을 멈추고(보고는 메모리에 남음) 실시간으로
        await lw.start()
    else:
        await lw.stop()  # 실시간 보고는 DB 에 남아 실시간을 다시 켜면 돌아온다
        t = req.from_ or DEFAULT_FROM
        await w.start(t if t.tzinfo else t.replace(tzinfo=UTC), req.speed_s)
    _MODE = req.mode
    return _snap(_MODE, w, lw)


@router.post("/watch/stop")
async def stop(w: Watch = Depends(get_watch), lw: LiveWatch = Depends(get_live)):
    await (lw if _MODE == "live" else w).stop()
    return _snap(_MODE, w, lw)


@router.get("/watch/state")
async def state(
    mode: Literal["live", "replay"] | None = None, w: Watch = Depends(get_watch), lw: LiveWatch = Depends(get_live)
):
    if (mode or _MODE) == "live":
        await lw.ensure_loaded()  # 서버 재시작 뒤 감시를 안 켜도 밤사이 보고가 보이게
        await get_collision().ensure_loaded()
    return _snap(mode or _MODE, w, lw)  # mode 로 다른 모드를 들여다봐도 돌고 있는 모드는 그대로


@router.post("/watch/reports/{rid}/decision")
async def decide(rid: str, req: DecisionReq, w: Watch = Depends(get_watch), lw: LiveWatch = Depends(get_live)):
    live = rid.startswith(("L", "C"))
    try:
        if rid.startswith("C"):
            await get_collision().decide(rid, req.decision)
        elif live:
            await lw.ensure_loaded()
            await lw.decide(rid, req.decision)
        elif req.decision == "undo":
            raise KeyError(rid)
        else:
            w.decide(rid, req.decision)
    except KeyError:
        raise HTTPException(404, f"이 판단을 할 수 없는 보고: {rid}")
    return _snap("live" if live else "replay", w, lw)


@router.get("/watch/cases")
async def cases(
    mode: Literal["live", "replay"] = "live", w: Watch = Depends(get_watch), lw: LiveWatch = Depends(get_live)
):
    """확인(confirmed)된 AIS 끊김 보고 → 수색 재현 사건. 직전 항적을 저장하지 않은 옛 보고는 이력 DB 에서 채운다"""
    if mode == "live":
        await lw.ensure_loaded()
    reps = lw.reports if mode == "live" else w.reports
    out = []
    for r in reps:
        if r.get("kind") != "gap" or r.get("status") != "confirmed":
            continue
        c = case_from_report(r, mode)
        if not c["pre_track"] and c["excluded"] is None:
            try:
                lost = _epoch(c["lost_time"])
            except ValueError:
                c["excluded"] = "사건 시각 형식 오류"
            else:
                pts = await default_track(c)  # 실패하면 빈 목록 — UniTower 가 '끊기기 전 5분 항적 없음'으로 뺀다
                c["pre_track"] = [[float(x) for x in p] for p in pts if lost - PAD_MIN * 60 <= p[0] < lost + 60]
        out.append(c)
    return {"cases": out}


class Trace(BaseModel):
    t0: str
    dt: float
    drones: list[list[list[float]]]
    target: list[list[float]]
    found_step: int | None


class MethodResult(BaseModel):
    found: bool
    min: float | None
    trace: Trace | None = None


class SearchResult(BaseModel):
    model: str
    approx: Literal["straight"]
    delay_min: float
    methods: dict[str, MethodResult] = {}
    excluded: str | None = None


LOCAL = ("127.0.0.1", "::1", "testclient")  # testclient = TestClient 기본 주소


@router.post("/watch/cases/{rid}/search")
async def save_search(
    rid: str, req: SearchResult, request: Request, w: Watch = Depends(get_watch), lw: LiveWatch = Depends(get_live)
):
    """UniTower learn/eval_cases.py 가 수색 재현 결과를 써 넣는다 — 이 서버 안에서만"""
    if not request.client or request.client.host not in LOCAL:
        raise HTTPException(403, "이 서버 안에서만 쓸 수 있음")
    result = req.model_dump()
    try:
        if rid.startswith("L"):
            await lw.save_search(rid, result)
        else:
            r = next((r for r in w.reports if r["id"] == rid), None)
            if r is None:
                raise KeyError(rid)
            r["search"] = result
    except KeyError:
        raise HTTPException(404, f"없는 보고: {rid}")
    return {"ok": True}


@router.get("/watch/cases/{rid}/search")
async def get_search(rid: str, w: Watch = Depends(get_watch), lw: LiveWatch = Depends(get_live)):
    """수색 재현 결과 전체(자취 포함) — 장면을 열 때만. 상태 폴링에선 자취를 뺀다(cases.slim)"""
    if rid.startswith("L"):
        await lw.ensure_loaded()
        reps = lw.reports
    else:
        reps = w.reports
    r = next((r for r in reps if r["id"] == rid), None)
    if r is None or not r.get("search"):
        raise HTTPException(404, f"수색 재현 없음: {rid}")
    return r["search"]


async def autostart_live():
    """WATCH_LIVE_AUTOSTART=true 면 서버 기동 때 실시간 감시를 켠다(lifespan)"""
    global _MODE
    _MODE = "live"
    await get_live().start()
