"""실시간 충돌 위험 — 부산 관제 해역(북항 안쪽 제외). 10초 충돌 스캐너 결과에서 같은 쌍을 한 에피소드(10분)로 묶어
카드를 '즉시' 띄우고, 에이전트 조사는 뒤에서 하나씩 돌려 판정을 붙인다.

- '정상 작업' 판정 → 접는다(지우지 않음). '모름'·'조사 실패' → 펼친 채.
- 정원: 지난 60분 펼친 카드가 budget 이상이면 새 카드는 '정원 초과'로 접는다. 단 danger 는 넘어서도 펼친다. 조용히 버리는 경보는 없다.
- 기준(Rule)은 6주 채점(python -m backend.vts.backtest)으로 고른 값 — config VTS_RULE_K·VTS_RULE_TCPA.
스펙: docs/superpowers/specs/2026-12-11-vts-encounter-watch-design.md
"""

import asyncio
import logging
from collections import deque
from datetime import UTC, datetime, timedelta

from backend.vts.alarms import Rule, apply_rule
from backend.vts.frames import VTS_BOX, in_basin, pair_mid
from backend.vts.verdict import collision_question, parse_verdict

from .cases import slim
from .watch_store import Store

log = logging.getLogger(__name__)
MODE = "collision"  # 보고 저장소의 모드 — 실시간 감시(L 번호)와 섞이지 않게
GAP = timedelta(minutes=10)  # 같은 쌍이 이만큼 끊기면 새 에피소드(채점과 같음)
KEEP = timedelta(hours=2)  # 화면에 남기는 기간
MAX_QUEUE = 20  # 조사 대기가 이보다 길면 가장 오래된 것은 조사 생략으로 표시
_SEV = {"danger": 0, "caution": 1, "warning": 2}


async def default_investigate(q: str, now: datetime) -> dict:
    from . import agent
    from .tools import Ctx

    return await agent.run(q, [], {}, ctx=Ctx(now=now, ui=False))


class CollisionWatch:
    def __init__(
        self, store: Store | None = None, investigate=None, now=None, box=VTS_BOX, rule: Rule = Rule(), budget: int = 30
    ):
        self.store = store or Store()
        self.investigate = investigate or default_investigate
        self.now = now or (lambda: datetime.now(UTC))
        self.box, self.rule, self.budget = box, rule, budget
        self.reports: list[dict] = []
        self._active: dict[tuple, dict] = {}  # 쌍 → 진행 중 에피소드의 카드
        self._queue: deque = deque()
        self._worker: asyncio.Task | None = None
        self._no = 0
        self._loaded = False
        self._load_lock = asyncio.Lock()  # 기동 직후 state 와 스캐너가 동시에 불러 카드·번호를 덮어쓰지 않게

    async def ensure_loaded(self):
        async with self._load_lock:
            if self._loaded:
                return
            now = self.now()
            rows = await asyncio.to_thread(self.store.load_reports, MODE, now - KEEP)
            self.reports = rows
            self._no = await asyncio.to_thread(self.store.max_report_no, MODE)
            for r in rows:
                if r.get("verdict") is None:  # 조사 대기 중 서버가 꺼짐(kill -9) — 대기 줄은 복원하지 않는다
                    r["verdict"] = "조사 실패(서버 재시작)"
                    await self._save(r)
                if now - datetime.fromisoformat(r.get("t_last") or r["created_at"]) <= GAP:
                    self._active[tuple(r["mmsi"])] = r
            self._loaded = True

    def _in_area(self, risk: dict) -> bool:
        lat, lon = pair_mid(risk)
        s, w, n, e = self.box
        return s <= lat <= n and w <= lon <= e and not in_basin(lat, lon)

    def _shown_last_hour(self, now: datetime) -> int:
        return sum(
            1
            for r in self.reports
            if not r.get("collapsed") and now - datetime.fromisoformat(r["created_at"]) <= timedelta(hours=1)
        )

    async def _save(self, r: dict):
        await asyncio.to_thread(self.store.save_report, r, MODE)

    async def step(self, risks: list[dict]):
        await self.ensure_loaded()
        now = self.now()
        for risk in apply_rule([r for r in risks if self._in_area(r)], self.rule):
            pair = tuple(sorted((str(risk["ship_a"]["mmsi"]), str(risk["ship_b"]["mmsi"]))))
            rule = {k: risk[k] for k in ("severity", "dcpa_nm", "tcpa_min", "encounter")}
            r = self._active.get(pair)
            if r is not None and now - datetime.fromisoformat(r["t_last"]) <= GAP:
                r["t_last"] = now.isoformat()
                if _SEV[rule["severity"]] < _SEV[r["rule"]["severity"]]:
                    r["rule"], r["score"] = rule, 3 - _SEV[rule["severity"]]
                    if rule["severity"] == "danger" and r["collapsed"] == "정원 초과":  # 위험은 정원을 넘어도 펼친다
                        r["collapsed"] = False
                    await self._save(r)
                continue
            self._no += 1
            a, b = risk["ship_a"], risk["ship_b"]
            full = self._shown_last_hour(now) >= self.budget and rule["severity"] != "danger"
            r = {
                "id": f"C{self._no}",
                "key": f"collision:{pair[0]}:{pair[1]}:{now:%Y-%m-%dT%H:%M:%S}",
                "kind": "collision",
                "area": "부산",
                "at": now.strftime("%Y-%m-%dT%H:%MZ"),
                "mmsi": list(pair),
                "score": 3 - _SEV[rule["severity"]],
                "title": f"충돌 위험 · {a.get('name') or a['mmsi']} ↔ {b.get('name') or b['mmsi']}",
                "summary": "",
                "answer": {},
                "status": "open",
                "created_at": now.isoformat(),
                "t_last": now.isoformat(),
                "rule": rule,
                "verdict": None,
                "collapsed": "정원 초과" if full else False,
                "ships": [{k: s.get(k) for k in ("mmsi", "name", "type", "lat", "lng", "sog", "cog")} for s in (a, b)],
            }
            self._active[pair] = r
            self.reports.append(r)
            await self._save(r)
            self._queue.append((r, risk, now))
        while len(self._queue) > MAX_QUEUE:  # 밀리면 오래된 것부터 조사 생략 — 카드는 남는다
            r, _, _ = self._queue.popleft()
            r["verdict"] = "조사 생략(대기 초과)"
            await self._save(r)
        cutoff = now - KEEP
        self.reports = [r for r in self.reports if datetime.fromisoformat(r["created_at"]) >= cutoff]
        self._active = {p: r for p, r in self._active.items() if now - datetime.fromisoformat(r["t_last"]) <= GAP}
        if self._queue and (self._worker is None or self._worker.done()):
            self._worker = asyncio.create_task(self.drain())

    async def drain(self):
        while self._queue:
            r, risk, at = self._queue.popleft()
            try:
                ans = await self.investigate(collision_question(risk), at)
                failed = bool(ans.get("failed"))
            except Exception as e:  # LLM 끊김 — 카드는 그대로, 판정만 실패
                log.warning("collision watch: 조사 실패 %s — %s", r["id"], e)
                ans, failed = {"text": f"조사 실패: {type(e).__name__}: {e}"}, True
            r["answer"] = {k: ans.get(k) for k in ("text", "evidence", "actions", "steps", "cards")}
            r["verdict"] = "조사 실패" if failed else parse_verdict(ans.get("text", ""))
            if r["verdict"] == "정상 작업":
                r["collapsed"] = "정상 작업"
            await self._save(r)

    async def decide(self, report_id: str, decision: str) -> dict:
        await self.ensure_loaded()
        r = next((r for r in self.reports if r["id"] == report_id), None)
        undo = decision == "undo"
        if r is None or r["status"] not in (("confirmed", "dismissed") if undo else ("open",)):
            raise KeyError(report_id)
        if undo:
            await asyncio.to_thread(self.store.undecide, r["key"], MODE)
            r["status"] = "open"
        else:
            await asyncio.to_thread(self.store.decide, r["key"], r, decision, MODE)
            r["status"] = {"confirm": "confirmed", "dismiss": "dismissed"}[decision]
        await self._save(r)
        return r

    def snapshot(self) -> dict:
        rs = sorted(
            self.reports, key=lambda r: (_SEV[r["rule"]["severity"]], -int(r["id"][1:]))
        )  # 위험 순, 같은 등급은 최신 먼저
        return {
            "open": [slim(r) for r in rs if not r.get("collapsed")],
            "collapsed": [slim(r) for r in rs if r.get("collapsed")],
            "budget": self.budget,
            "shown_last_hour": self._shown_last_hour(self.now()),
            "queued": len(self._queue),
            "rule": {"k": self.rule.k, "tcpa_max": self.rule.tcpa_max},
            "box": self.box,
        }
