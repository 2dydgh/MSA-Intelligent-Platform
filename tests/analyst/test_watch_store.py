"""감시 저장소 — 보고 표·모드별 판단·옛 DB 이전 (backend/analyst/watch_store.py)"""

import sqlite3
from datetime import UTC

from backend.analyst.watch_store import Store

REP = {
    "id": "L3",
    "key": "gap:1:T",
    "kind": "gap",
    "area": "인천",
    "at": "T",
    "mmsi": ["1"],
    "score": 2.0,
    "title": "t",
    "summary": "s",
    "answer": {"text": "a"},
    "status": "open",
    "created_at": "2026-12-09T00:00:00+00:00",
}


def test_report_roundtrip_and_numbering(tmp_path):
    s = Store(str(tmp_path / "d.sqlite3"))
    s.save_report(REP)
    assert s.load_reports()[0] == REP and s.max_report_no() == 3 and s.load_reports("replay") == []
    s.save_report({**REP, "status": "confirmed"})  # 같은 id 는 덮어씀
    assert [r["status"] for r in s.load_reports()] == ["confirmed"]


def test_load_reports_since(tmp_path):
    from datetime import datetime

    s = Store(str(tmp_path / "d.sqlite3"))
    s.save_report({**REP, "id": "L1", "created_at": "2026-12-07T00:00:00+00:00"})
    s.save_report(REP)
    assert [r["id"] for r in s.load_reports(since=datetime(2026, 12, 8, tzinfo=UTC))] == ["L3"]


def test_stats_split_by_mode_and_count_expired(tmp_path):
    s = Store(str(tmp_path / "d.sqlite3"))
    s.decide("a", {"id": "w1"}, "confirm")
    s.decide("b", {"id": "L1"}, "dismiss", mode="live")
    s.save_report({**REP, "id": "L2", "status": "expired"})
    assert s.stats()["confirmed"] == 1 and s.stats()["decided"] == 1
    assert s.stats("live") == {"decided": 1, "confirmed": 0, "precision": 0.0, "expired": 1}


def test_old_db_without_mode_column_is_migrated(tmp_path):
    p = str(tmp_path / "d.sqlite3")
    db = sqlite3.connect(p)
    db.execute("""create table decisions (key text primary key, report_id text, kind text, mmsi text, replay_at text,
                  score real, decision text, decided_at text, summary text)""")
    db.execute("insert into decisions values ('k','w1','gap','[]','T',1,'confirm','T','s')")
    db.commit()
    db.close()
    s = Store(p)
    assert s.stats()["confirmed"] == 1 and s.stats("live")["decided"] == 0


def test_extra_survives_reload_and_old_file_migrates(tmp_path):
    p = str(tmp_path / "d.sqlite3")
    old = sqlite3.connect(p)  # extra 열 없는 옛 표
    old.execute("""create table reports (id text primary key, mode text, key text, kind text, area text, at text, mmsi text,
                   score real, title text, summary text, answer text, status text, created_at text)""")
    old.commit()
    old.close()
    s = Store(p)
    rep = {
        "id": "L1",
        "key": "k",
        "kind": "gap",
        "mmsi": ["1"],
        "answer": {},
        "status": "confirmed",
        "created_at": "2026-12-10T00:00",
        "event": {"mmsi": "1"},
        "facts": ["f"],
        "pre_track": [[1.0, 2.0, 3.0, 4.0]],
        "search": {"model": "x"},
    }
    s.save_report(rep)
    got = Store(p).load_reports()[0]
    assert (
        got["event"] == {"mmsi": "1"}
        and got["facts"] == ["f"]
        and got["pre_track"] == [[1.0, 2.0, 3.0, 4.0]]
        and got["search"] == {"model": "x"}
    )
