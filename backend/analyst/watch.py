"""이력 재생 감시 루프 — 재생 시계를 '지금'으로 두고 규칙 도구로 후보를 찾아 분석 에이전트가 먼저 조사한다.
열린 보고가 정원(5)이면, 또는 조사하는 동안엔 시계가 멈춘다. 사람이 확인/기각하면 watch_store 에 남는다.
detect·investigate 는 주입 가능 — 테스트는 DB·LLM 없이 돈다. 서버(12081) 안 asyncio 작업 하나로만 돈다."""

import asyncio
import heapq
import itertools
import logging
from datetime import UTC, datetime, timedelta

from . import places
from .cases import slim
from .evidence import PAD_MIN, _epoch, focus_action, gap_context
from .watch_store import Store

log = logging.getLogger(__name__)
AREAS = ("부산", "인천")
DETECT_TOOLS = {"gap": "find_ais_gaps", "encounter": "find_encounters", "loiter": "find_loitering"}
FAIL_PREFIX = ("분석 모델에 연결할 수 없음", "전체 시간 한도")
KIND_NAME = {"gap": "AIS 끊김", "encounter": "해상 조우", "loiter": "배회"}


def _mmsis(kind: str, ev: dict) -> list[str]:
    return sorted([str(ev["a"]), str(ev["b"])]) if kind == "encounter" else [str(ev["mmsi"])]


def event_key(kind: str, ev: dict) -> str:
    t = ev.get("lost_time") if kind == "gap" else ev.get("start_time")
    return ":".join([kind, *_mmsis(kind, ev), str(t)])


def score(kind: str, ev: dict) -> float:
    """층(불가능 끊김 3 > 끊김 2 > 조우 1 > 배회 0) × 1000 + 층 안의 크기(거리 km·시간)"""
    if kind == "gap":
        return (3 if ev.get("implausible") else 2) * 1000 + min(float(ev.get("dist_km") or 0), 999)
    return (1 if kind == "encounter" else 0) * 1000 + min(float(ev.get("hours") or 0), 999)


async def default_track(ev: dict) -> list:
    """끊기기 직전·다시 잡힌 직후 항적(이력 DB). 실패하면 빈 목록 — 근거 사실에 '항적 없음'으로 남는다"""
    from . import db

    pad = timedelta(minutes=PAD_MIN + 1)
    try:
        t0 = datetime.fromtimestamp(_epoch(ev["lost_time"]), UTC) - pad
        t1 = datetime.fromtimestamp(_epoch(ev["back_time"]), UTC) + pad
        return await db.fetch_track(str(ev["mmsi"]), t0, t1)
    except Exception as e:
        log.warning("끊김 앞뒤 항적 조회 실패 %s: %s", ev.get("mmsi"), e)
        return []


async def context(kind: str, ev: dict, track) -> dict | None:
    """끊김 보고만 — 코드가 계산한 근거 사실·직전/직후 항적(evidence.gap_context)"""
    if kind != "gap":
        return None
    try:
        return gap_context(ev, await track(ev))
    except (KeyError, ValueError) as e:  # 시각·좌표가 빠진 사건 — 근거 없이 보고는 계속
        log.warning("끊김 근거 계산 실패 %s: %s", ev.get("mmsi"), e)
        return None


def question(kind: str, ev: dict, area: str, facts: list[str] | None = None) -> str:
    tail = (
        "앞뒤 항적·신원·주변 배를 조사하고, 의심 지표인지와 한계를 짧게 보고해. "
        "답의 첫 줄은 반드시 `판정: 의심 높음|의심 낮음|판단 불가 — 이유 한 줄` 형식으로 써."
    )
    if facts:
        tail += " 이미 계산된 사실(그대로 믿어도 됨): " + " / ".join(facts)
    if kind == "gap":
        extra = " 끊긴 사이 필요한 속력이 물리적으로 불가능하다." if ev.get("implausible") else ""
        return (
            f"MMSI {ev['mmsi']} 가 {ev.get('lost_time')} UTC {area} 앞바다에서 {ev['gap_min']}분 동안 AIS 가 끊긴 사이 "
            f"{ev['dist_km']} km 움직였다.{extra} 이 배의 {tail}"
        )
    if kind == "encounter":
        return (
            f"MMSI {ev['a']} 와 {ev['b']} 가 {ev.get('start_time')} UTC 부터 {area} 앞바다에서 {ev['hours']}시간 동안 "
            f"500 m 안에서 느리게 함께 있었다(해상 조우). 두 배의 {tail}"
        )
    return (
        f"MMSI {ev['mmsi']} 가 {ev.get('start_time')} UTC 부터 {area} 앞바다에서 {ev['hours']}시간 동안 2노트 미만으로 머물렀다(배회). "
        f"이 배의 {tail}"
    )


def _title_summary(kind: str, ev: dict) -> tuple[str, str]:
    if kind == "gap":
        s = f"{ev['gap_min']}분 끊긴 사이 {ev['dist_km']} km 이동" + (
            " · 물리적으로 불가능한 속력" if ev.get("implausible") else ""
        )
        return f"AIS 끊김 · MMSI {ev['mmsi']}", s
    if kind == "encounter":
        return "해상 조우 · 2척", f"{ev['a']} ↔ {ev['b']} {ev['hours']}시간 근접"
    return f"배회 · MMSI {ev['mmsi']}", f"{ev['hours']}시간 2노트 미만으로 머묾"


async def default_detect(now: datetime, lookback: timedelta = timedelta(hours=6)) -> list[tuple[str, dict, str]]:
    from .tools import Ctx, call

    out = []
    for name in AREAS:
        p = places.resolve_place(name)
        area = list(places.area_around(p["lat"], p["lon"], p["radius_km"]))
        args = {
            "area": area,
            "start": (now - lookback).strftime("%Y-%m-%dT%H:%MZ"),
            "end": now.strftime("%Y-%m-%dT%H:%MZ"),
        }
        for kind, tool in DETECT_TOOLS.items():
            r = await call(Ctx(now=now, vessels=[], gps=[], replay=True), tool, args)
            if r["ok"]:
                out += [(kind, ev, name) for ev in r["data"].get("events") or []]
    return out


async def default_investigate(q: str, now: datetime) -> dict:
    from . import agent
    from .tools import Ctx

    return await agent.run(q, [], {}, ctx=Ctx(now=now, replay=True, ui=False))


class Watch:
    def __init__(
        self,
        detect=None,
        investigate=None,
        store: Store | None = None,
        *,
        quota=5,
        step=timedelta(hours=1),
        lookback=timedelta(hours=6),
        tick_s=2.0,
        end=datetime(2026, 6, 20, tzinfo=UTC),
        track=None,
    ):
        self.detect = detect or (lambda now: default_detect(now, lookback))
        self.track = track or default_track
        self.investigate = investigate or default_investigate
        self.store = store or Store()
        self.quota, self.step, self.tick_s, self.end = quota, step, tick_s, end
        self.clock = datetime(2026, 6, 10, tzinfo=UTC)
        self.state = "멈춤"
        self._task: asyncio.Task | None = None
        self._reset()

    def _reset(self):
        self.reports: list[dict] = []
        self._queue: list = []  # (-점수, 순번, kind, ev, area)
        self._seen_keys: set[str] = set()
        self._seen_mmsi: set[str] = set()  # 같은 배는 재생 한 번에 한 번만 보고
        self._n = itertools.count(1)

    def _open(self) -> list[dict]:
        return [r for r in self.reports if r["status"] == "open"]

    async def step_once(self):
        if len(self._open()) >= self.quota:
            self.state = "판단 대기"
            return
        if self._queue:
            _, _, kind, ev, area = heapq.heappop(self._queue)
            self.state = "AI 조사 중"
            self.reports.append(await self._investigate(kind, ev, area))
            self.state = "재생 중"
            return
        if self.clock >= self.end:
            self.state = "끝"
            return
        self.clock = min(self.clock + self.step, self.end)
        for kind, ev, area in await self.detect(self.clock):
            key, ms = event_key(kind, ev), _mmsis(kind, ev)
            if key in self._seen_keys or any(m in self._seen_mmsi for m in ms):
                continue
            self._seen_keys.add(key)
            self._seen_mmsi.update(ms)
            heapq.heappush(self._queue, (-score(kind, ev), next(self._n), kind, ev, area))
        self.state = "재생 중"

    async def _investigate(self, kind, ev, area) -> dict:
        rep = {
            "id": f"w{len(self.reports) + 1}",
            "key": event_key(kind, ev),
            "kind": kind,
            "area": area,
            "at": ev.get("lost_time") or ev.get("start_time"),
            "mmsi": _mmsis(kind, ev),
            "score": score(kind, ev),
            "title": KIND_NAME.get(kind, kind),
            "summary": "",
            "replay_now": self.clock.isoformat(),
            "event": ev,
        }
        ctx = None
        try:
            rep["title"], rep["summary"] = _title_summary(kind, ev)
            ctx = await context(kind, ev, self.track)
            if ctx:
                rep["facts"], rep["pre_track"] = ctx["facts"], ctx["pre_track"]
            ans = await self.investigate(question(kind, ev, area, ctx and ctx["facts"]), self.clock)
            failed = bool(ans.get("failed")) or str(ans.get("text", "")).startswith(FAIL_PREFIX)
        except Exception as e:  # LLM 끊김 등 — 루프는 계속, 정원에 안 넣는다
            ans, failed = {"text": f"조사 실패: {type(e).__name__}: {e}"}, True
        keep = ("text", "evidence", "actions", "steps", "cards")
        rep["answer"] = {k: ans.get(k) for k in keep}
        try:  # 지도에 보고 대상 사건을 늘 먼저 — 좌표가 없는 사건이면 건너뜀
            rep["answer"]["actions"] = [focus_action(kind, ev, ctx), *(rep["answer"].get("actions") or [])]
        except KeyError:
            pass
        rep["status"] = "failed" if failed else "open"
        return rep

    def decide(self, report_id: str, decision: str) -> dict:
        r = next((r for r in self.reports if r["id"] == report_id), None)
        if r is None or r["status"] != "open":
            raise KeyError(report_id)
        self.store.decide(r["key"], r, decision)
        r["status"] = {"confirm": "confirmed", "dismiss": "dismissed"}[decision]
        return r

    def snapshot(self) -> dict:
        closed = [r for r in self.reports if r["status"] != "open"]
        return {
            "running": bool(self._task and not self._task.done()),
            "state": self.state,
            "clock": self.clock.isoformat(),
            "queued": len(self._queue),
            "quota": self.quota,
            "open": [slim(r) for r in self._open()],
            "closed": [slim(r) for r in closed[-10:][::-1]],
            "stats": self.store.stats(),
        }

    async def start(self, from_: datetime, speed_s: float | None = None):
        if self._task and not self._task.done():
            return
        self._reset()
        self.clock = from_
        if speed_s is not None:
            self.tick_s = speed_s
        self.state = "재생 중"
        self._task = asyncio.create_task(self._loop())

    async def _loop(self):
        try:
            while self.state != "끝":
                await self.step_once()
                await asyncio.sleep(self.tick_s)
        except asyncio.CancelledError:
            raise
        except Exception as e:  # 조용히 죽지 않게 — 화면에 '오류'로 보이고 로그에 남긴다
            log.exception("watch loop crashed")
            self.state = f"오류: {type(e).__name__}"

    async def stop(self):
        if self._task and not self._task.done():
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
        if self.state != "끝":
            self.state = "멈춤"
