"""감시 보고·사람 판단 기록 — 사건 키당 마지막 판단만 센다(정밀도 = 확인 / (확인 + 기각)), 모드(live/replay)별.

실시간 보고는 reports 표에 남겨 서버를 다시 켜도 열린 보고·번호가 이어진다(재생 보고는 메모리만).
"""

import json
import os
import sqlite3
import threading
from datetime import UTC, datetime

DEFAULT_PATH = "var/watch/decisions.sqlite3"
DECISIONS = ("confirm", "dismiss")
_REPORT_COLS = (
    "id",
    "mode",
    "key",
    "kind",
    "area",
    "at",
    "mmsi",
    "score",
    "title",
    "summary",
    "answer",
    "status",
    "created_at",
    "extra",
)
EXTRA_KEYS = (
    "event",
    "facts",
    "pre_track",
    "search",
    "rule",
    "verdict",
    "collapsed",
    "ships",
    "t_last",
)  # 보고에 나중에 붙은 값 — extra 열(JSON) 하나에


class Store:
    def __init__(self, path: str = DEFAULT_PATH):
        os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
        self._db = sqlite3.connect(path, check_same_thread=False)
        self._lock = threading.Lock()
        with self._lock:
            self._db.execute("""create table if not exists decisions (
                key text primary key, report_id text, kind text, mmsi text, replay_at text, score real,
                decision text, decided_at text, summary text, mode text default 'replay')""")
            cols = {r[1] for r in self._db.execute("pragma table_info(decisions)")}
            if "mode" not in cols:  # 옛 파일 — 그때 판단은 모두 재생
                self._db.execute("alter table decisions add column mode text default 'replay'")
            self._db.execute("""create table if not exists reports (
                id text primary key, mode text, key text, kind text, area text, at text, mmsi text, score real,
                title text, summary text, answer text, status text, created_at text, extra text)""")
            if "extra" not in {r[1] for r in self._db.execute("pragma table_info(reports)")}:  # 옛 파일
                self._db.execute("alter table reports add column extra text")
            self._db.commit()

    def decide(self, key: str, report: dict, decision: str, mode: str = "replay") -> None:
        if decision not in DECISIONS:
            raise ValueError(f"판단은 {DECISIONS} 중 하나: {decision}")
        row = (
            key,
            report.get("id"),
            report.get("kind"),
            json.dumps(report.get("mmsi")),
            report.get("at"),
            report.get("score"),
            decision,
            datetime.now(UTC).isoformat(),
            report.get("summary"),
            mode,
        )
        with self._lock:
            self._db.execute("insert or replace into decisions values (?,?,?,?,?,?,?,?,?,?)", row)
            self._db.commit()

    def stats(self, mode: str = "replay") -> dict:
        with self._lock:
            n, ok = self._db.execute(
                "select count(*), coalesce(sum(decision = 'confirm'), 0) from decisions where mode = ?", (mode,)
            ).fetchone()
            exp = self._db.execute(
                "select count(*) from reports where mode = ? and status = 'expired'", (mode,)
            ).fetchone()[0]
        out = {"decided": n, "confirmed": ok, "precision": round(ok / n, 4) if n else None}
        return out if mode == "replay" else {**out, "expired": exp}  # 재생은 만료가 없다 — 기존 모양 유지

    def undecide(self, key: str, mode: str = "live") -> None:
        """잘못 누른 판단 되돌리기 — 정밀도에서 뺀다"""
        with self._lock:
            self._db.execute("delete from decisions where key = ? and mode = ?", (key, mode))
            self._db.commit()

    def save_report(self, rep: dict, mode: str = "live") -> None:
        extra = {k: rep[k] for k in EXTRA_KEYS if k in rep}
        row = {
            **rep,
            "mode": mode,
            "mmsi": json.dumps(rep.get("mmsi")),
            "answer": json.dumps(rep.get("answer"), ensure_ascii=False),
            "extra": json.dumps(extra, ensure_ascii=False),
        }
        with self._lock:
            self._db.execute(
                f"insert or replace into reports values ({','.join('?' * len(_REPORT_COLS))})",
                tuple(row.get(c) for c in _REPORT_COLS),
            )
            self._db.commit()

    def load_reports(self, mode: str = "live", since: datetime | None = None) -> list[dict]:
        with self._lock:
            rows = self._db.execute(
                "select * from reports where mode = ? and created_at >= ? order by created_at",
                (mode, since.isoformat() if since else ""),
            ).fetchall()
        out = []
        for r in rows:
            d = dict(zip(_REPORT_COLS, r))
            d.pop("mode")
            d["mmsi"], d["answer"] = json.loads(d["mmsi"]), json.loads(d["answer"])
            d.update(json.loads(d.pop("extra") or "{}"))
            out.append(d)
        return out

    def max_report_no(self, mode: str = "live") -> int:
        with self._lock:
            ids = [r[0] for r in self._db.execute("select id from reports where mode = ?", (mode,))]
        return max((int(i[1:]) for i in ids if i[1:].isdigit()), default=0)
