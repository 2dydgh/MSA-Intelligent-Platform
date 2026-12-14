"""실시간 감시 — 실제 현재 시각으로, 이름 붙은 감시 해역 중 지금 배가 들어오는 곳만 10 분마다 최근 6 시간을 훑는다.

후보 고르기(event_key·score·question)는 재생 감시(watch.py)와 같다. 다른 점:
- 같은 사건·같은 배는 24 시간에 한 번(재생은 '한 번 돌릴 때 한 번'). 조사 실패는 창에 안 넣는다 — LLM 복구 뒤 다시 잡게.
- 증인 없는 AIS 끊김(수신 공백일 수 있음)은 뺀다. 물리적으로 불가능한 끊김은 예외(MMSI 중복·위장 신호).
- 열린 보고는 24 시간 판단이 없으면 만료. 보고는 저장돼 서버를 다시 켜도 남고 번호(L{n})가 이어진다.
- LLM 이 연속 3 번 실패하면 멈추고 이유를 띄운다. 피드가 끊겨(DB fallback) 있으면 훑지 않는다.
스펙: docs/superpowers/specs/2026-12-09-live-watch-design.md
"""

import asyncio
import heapq
import itertools
import logging
from datetime import UTC, datetime, timedelta

from . import places
from .cases import search_counts, slim
from .evidence import focus_action
from .watch import (
    DETECT_TOOLS,
    FAIL_PREFIX,
    KIND_NAME,
    _mmsis,
    _title_summary,
    context,
    default_track,
    event_key,
    question,
    score,
)
from .watch_store import Store

log = logging.getLogger(__name__)
LIVE_AREAS = ("부산", "인천", "울산", "대한해협", "도쿄만", "상하이", "대만해협", "싱가포르 해협")
FAIL_RETRY = timedelta(hours=1)  # 조사 실패한 사건은 이만큼 뒤에 다시 — 24 시간 창엔 안 넣는다(스펙)
MIN_SHIPS = 5  # 해역 안 최근 15 분(피드가 15 분 넘은 배를 뺌) 배가 이만큼이면 '수신 중'
FEED_DOWN_BELOW = 100  # = ais_fallback.FALLBACK_THRESHOLD — 실시간 배가 이보다 적으면 피드가 DB 스냅샷으로 바뀐 상태
S_RUN, S_WAIT, S_AI, S_FEED, S_LLM, S_STOP = (
    "실시간 감시 중",
    "판단 대기",
    "AI 조사 중",
    "실시간 피드 끊김",
    "LLM 연결 안 됨 — 다시 시작하세요",
    "멈춤",
)


def _box(name: str):
    p = places.resolve_place(name)
    return places.area_around(p["lat"], p["lon"], p["radius_km"])


def receiving(vessels: list[dict], areas=LIVE_AREAS) -> dict[str, int]:
    """해역 이름 → 사각형 안 배 수(위치 있는 배만)"""
    boxes = {n: _box(n) for n in areas}
    out = dict.fromkeys(areas, 0)
    for v in vessels:
        la, lo = v.get("lat"), v.get("lng")
        if la is None or lo is None:
            continue
        for n, (s, w, nn, e) in boxes.items():
            if s <= la <= nn and w <= lo <= e:
                out[n] += 1
    return out


def keep_candidate(kind: str, ev: dict) -> bool:
    return kind != "gap" or bool(ev.get("implausible")) or ev.get("witnessed", True)


async def default_detect(
    now: datetime, areas: list[str], lookback: timedelta = timedelta(hours=6)
) -> list[tuple[str, dict, str]]:
    from .tools import Ctx, call

    out = []
    for name in areas:  # 차례로 — 분석 DB 풀(2 연결)을 history_writer 와 나눠 쓴다
        args = {
            "area": list(_box(name)),
            "start": (now - lookback).strftime("%Y-%m-%dT%H:%MZ"),
            "end": now.strftime("%Y-%m-%dT%H:%MZ"),
        }
        for kind, tool in DETECT_TOOLS.items():
            r = await call(Ctx(now=now, vessels=[], gps=[]), tool, args)
            if r["ok"]:
                out += [(kind, ev, name) for ev in r["data"].get("events") or []]
            else:  # 이 해역은 이번 회차에 못 봄 — 조용히 넘기면 '감시 중'인데 눈먼 해역이 된다
                log.warning("live watch: %s %s 실패 — %s", name, tool, r.get("error"))
    return out


async def default_investigate(q: str, now: datetime) -> dict:
    from . import agent
    from .tools import Ctx

    return await agent.run(q, [], {}, ctx=Ctx(now=now, ui=False))


def _default_vessels() -> list[dict]:
    from backend.services.ais_stream import get_ais_vessels

    return get_ais_vessels()


def _t(iso: str) -> datetime:
    return datetime.fromisoformat(iso)


class LiveWatch:
    def __init__(
        self,
        detect=None,
        investigate=None,
        store: Store | None = None,
        *,
        vessels=None,
        now=None,
        quota=5,
        interval=timedelta(minutes=10),
        lookback=timedelta(hours=6),
        dedupe=timedelta(hours=24),
        expire=timedelta(hours=24),
        max_fail=3,
        tick_s=5.0,
        track=None,
    ):
        self.detect = detect or (lambda now, areas: default_detect(now, areas, lookback))
        self.track = track or default_track
        self.investigate = investigate or default_investigate
        self.store = store or Store()
        self.vessels = vessels or _default_vessels
        self.now = now or (lambda: datetime.now(UTC))
        self.quota, self.interval, self.dedupe, self.expire, self.max_fail, self.tick_s = (
            quota,
            interval,
            dedupe,
            expire,
            max_fail,
            tick_s,
        )
        self.state = S_STOP
        self._task: asyncio.Task | None = None
        self.reports: list[dict] = []
        self._queue: list = []  # (-점수, 순번, kind, ev, area)
        self._seq = itertools.count(1)
        self._pending: set[str] = set()  # 큐에 있는 사건 키·MMSI — 같은 회차·다음 회차 중복 방지
        self._last: dict[str, datetime] = {}  # 사건 키·MMSI → 마지막 보고(실패 아님) 시각
        self._failed_at: dict[
            str, datetime
        ] = {}  # 사건 키 → 조사 실패 시각(메모리만 — start() 가 비워 LLM 복구 뒤 다시 잡음)
        self._no = 0
        self._fails = 0
        self._halted = False
        self._next_scan: datetime | None = None
        self._areas = [{"name": n, "ships": 0, "receiving": False} for n in LIVE_AREAS]
        self.dropped_unwitnessed = 0
        self._stats = {"decided": 0, "confirmed": 0, "precision": None, "expired": 0}
        self._loaded = False

    def _open(self) -> list[dict]:
        return [r for r in self.reports if r["status"] == "open"]

    async def _save(self, rep: dict):
        await asyncio.to_thread(self.store.save_report, rep, "live")

    async def _refresh_stats(self):
        self._stats = await asyncio.to_thread(self.store.stats, "live")

    def _remember(self, rep: dict, at: datetime):
        for k in (rep["key"], *rep["mmsi"]):
            self._last[k] = at

    async def _restore(self):
        """저장된 실시간 보고 — 지난 24 시간 것과 아직 열린 것만 메모리로, 오래된 열린 보고는 바로 만료"""
        # ponytail: 전부 읽고 메모리에서 거름 — 보고가 수만 건 쌓이면 '열린 것 또는 최근' 조건 조회로
        now = self.now()
        keep = max(self.dedupe, self.expire)
        rows = await asyncio.to_thread(self.store.load_reports, "live")
        self.reports = [r for r in rows if r["status"] == "open" or now - _t(r["created_at"]) < keep]
        self._no = await asyncio.to_thread(self.store.max_report_no, "live")
        self._last.clear()
        for r in self.reports:
            if r["status"] != "failed" and now - _t(r["created_at"]) < self.dedupe:
                self._remember(r, _t(r["created_at"]))
        await self._expire(now)
        await self._refresh_stats()
        self._loaded = True

    async def ensure_loaded(self):
        """감시를 켜지 않고도 저장된 보고를 보고 판단할 수 있게 — 처음 들여다볼 때 한 번 복원"""
        if not self._loaded:
            await self._restore()
        elif not (self._task and not self._task.done()):
            await self._expire(self.now())  # 감시가 꺼져 있어도 24시간 지난 보고는 만료로

    async def _expire(self, now: datetime):
        changed = False
        for r in self._open():
            if now - _t(r["created_at"]) >= self.expire:
                r["status"] = "expired"
                await self._save(r)
                changed = True
        if changed:
            await self._refresh_stats()

    def _recent(self, k: str, now: datetime) -> bool:
        return (
            k in self._pending
            or (k in self._last and now - self._last[k] < self.dedupe)
            or (k in self._failed_at and now - self._failed_at[k] < FAIL_RETRY)
        )

    async def step_once(self):
        now = self.now()
        await self._expire(now)
        full = len(self._open()) >= self.quota  # 정원이 차도 훑기·수신 표시는 계속 — 조사만 쉰다
        if self._queue and not full:
            _, _, kind, ev, area = heapq.heappop(self._queue)
            self.state = S_AI
            await self._investigate(kind, ev, area, now)
            if self._halted:
                return
            self.state = S_RUN
            return
        if self._next_scan and now < self._next_scan:
            if self.state != S_FEED:
                self.state = S_WAIT if full else S_RUN
            return
        self._next_scan = now + self.interval
        ships = self.vessels()
        if len(ships) < FEED_DOWN_BELOW:
            self._areas = [{"name": n, "ships": 0, "receiving": False} for n in LIVE_AREAS]
            self.state = S_FEED
            return
        counts = receiving(ships)
        self._areas = [{"name": n, "ships": c, "receiving": c >= MIN_SHIPS} for n, c in counts.items()]
        names = [a["name"] for a in self._areas if a["receiving"]]
        self.state = S_WAIT if full else S_RUN
        if not names:
            return
        for kind, ev, area in await self.detect(now, names):
            if not keep_candidate(kind, ev):
                self.dropped_unwitnessed += 1
                continue
            key, ms = event_key(kind, ev), _mmsis(kind, ev)
            if self._recent(key, now) or any(self._recent(m, now) for m in ms):
                continue
            self._pending.update([key, *ms])
            heapq.heappush(self._queue, (-score(kind, ev), next(self._seq), kind, ev, area))

    async def _investigate(self, kind, ev, area, now: datetime):
        key, ms = event_key(kind, ev), _mmsis(kind, ev)
        self._no += 1
        title, summary = _title_summary(kind, ev)
        rep = {
            "id": f"L{self._no}",
            "key": key,
            "kind": kind,
            "area": area,
            "at": ev.get("lost_time") or ev.get("start_time"),
            "mmsi": ms,
            "score": score(kind, ev),
            "title": title or KIND_NAME.get(kind, kind),
            "summary": summary,
            "answer": {},
            "status": "open",
            "created_at": now.isoformat(),
            "event": ev,
        }
        ctx = await context(kind, ev, self.track)
        if ctx:
            rep["facts"], rep["pre_track"] = ctx["facts"], ctx["pre_track"]
        try:
            ans = await self.investigate(question(kind, ev, area, ctx and ctx["facts"]), now)
            failed = bool(ans.get("failed")) or str(ans.get("text", "")).startswith(FAIL_PREFIX)
        except Exception as e:  # LLM 끊김 등 — 실패 보고로 남기고 정원엔 안 넣는다
            ans, failed = {"text": f"조사 실패: {type(e).__name__}: {e}"}, True
        rep["answer"] = {k: ans.get(k) for k in ("text", "evidence", "actions", "steps", "cards")}
        try:  # 지도에 보고 대상 사건을 늘 먼저 — 좌표가 없는 사건이면 건너뜀
            rep["answer"]["actions"] = [focus_action(kind, ev, ctx), *(rep["answer"].get("actions") or [])]
        except KeyError:
            pass
        self._pending.difference_update([key, *ms])
        if failed:
            rep["status"] = "failed"
            self._fails += 1
            self._failed_at[key] = now  # 같은 사건이 매번 '전체 시간 한도'로 실패해도 회차마다 다시 조사하지 않게
        else:
            self._fails = 0
            self._remember(rep, now)
        self.reports.append(rep)
        await self._save(rep)
        if self._fails >= self.max_fail:
            self._queue.clear()
            self._pending.clear()
            self._halted = True
            self.state = S_LLM

    async def decide(self, report_id: str, decision: str) -> dict:
        r = next((r for r in self.reports if r["id"] == report_id), None)
        undo = decision == "undo"
        if r is None or r["status"] not in (("confirmed", "dismissed") if undo else ("open",)):
            raise KeyError(report_id)
        if undo:  # 잘못 누른 판단 — 다시 열고 정밀도에서 뺀다
            await asyncio.to_thread(self.store.undecide, r["key"], "live")
            r["status"] = "open"
        else:
            await asyncio.to_thread(self.store.decide, r["key"], r, decision, "live")
            r["status"] = {"confirm": "confirmed", "dismiss": "dismissed"}[decision]
        await self._save(r)
        await self._refresh_stats()
        return r

    async def save_search(self, report_id: str, result: dict) -> None:
        """UniTower 수색 재현 결과를 보고에 붙이고 저장 — 같은 보고는 덮어씀"""
        await self.ensure_loaded()
        r = next((r for r in self.reports if r["id"] == report_id), None)
        if r is None:
            raise KeyError(report_id)
        r["search"] = result
        await self._save(r)

    def snapshot(self) -> dict:
        closed = [r for r in self.reports if r["status"] != "open"]
        return {
            "mode": "live",
            "running": bool(self._task and not self._task.done()),
            "state": self.state,
            "clock": self.now().isoformat(),
            "next_scan_at": self._next_scan.isoformat() if self._next_scan else None,
            "queued": len(self._queue),
            "quota": self.quota,
            "open": [slim(r) for r in self._open()],
            "closed": [slim(r) for r in closed[-10:][::-1]],
            "areas": self._areas,
            "dropped_unwitnessed": self.dropped_unwitnessed,
            "stats": self._stats,
            "search_counts": search_counts(self.reports),
        }

    async def start(self):
        if self._task and not self._task.done():
            return
        self._halted, self._fails, self._next_scan = False, 0, None
        self._queue.clear()
        self._pending.clear()
        self._failed_at.clear()
        await self._restore()
        self.state = S_RUN
        self._task = asyncio.create_task(self._loop())

    async def _loop(self):
        try:
            while not self._halted:
                await self.step_once()
                await asyncio.sleep(self.tick_s)
        except asyncio.CancelledError:
            raise
        except Exception as e:  # 조용히 죽지 않게 — 화면에 '오류'로 보이고 로그에 남긴다
            log.exception("live watch loop crashed")
            self.state = f"오류: {type(e).__name__}"

    async def stop(self):
        if self._task and not self._task.done():
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
        if not self._halted:
            self.state = S_STOP
