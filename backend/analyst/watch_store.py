"""감시 보고에 대한 사람의 판단 기록 — 사건 키당 마지막 판단만 센다(정밀도 = 확인 / (확인 + 기각))."""
import json
import os
import sqlite3
import threading
from datetime import datetime, timezone

DEFAULT_PATH = "var/watch/decisions.sqlite3"
DECISIONS = ("confirm", "dismiss")


class Store:
    def __init__(self, path: str = DEFAULT_PATH):
        os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
        self._db = sqlite3.connect(path, check_same_thread=False)
        self._lock = threading.Lock()
        with self._lock:
            self._db.execute("""create table if not exists decisions (
                key text primary key, report_id text, kind text, mmsi text, replay_at text, score real,
                decision text, decided_at text, summary text)""")
            self._db.commit()

    def decide(self, key: str, report: dict, decision: str) -> None:
        if decision not in DECISIONS:
            raise ValueError(f"판단은 {DECISIONS} 중 하나: {decision}")
        row = (key, report.get("id"), report.get("kind"), json.dumps(report.get("mmsi")), report.get("at"),
               report.get("score"), decision, datetime.now(timezone.utc).isoformat(), report.get("summary"))
        with self._lock:
            self._db.execute("insert or replace into decisions values (?,?,?,?,?,?,?,?,?)", row)
            self._db.commit()

    def stats(self) -> dict:
        with self._lock:
            n, ok = self._db.execute("select count(*), coalesce(sum(decision = 'confirm'), 0) from decisions").fetchone()
        return {"decided": n, "confirmed": ok, "precision": round(ok / n, 4) if n else None}
