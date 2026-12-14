"""근거 그림 액션 — backend/analyst/evidence.py: 도구 결과 → draw_evidence"""

from datetime import UTC, datetime

import pytest

from backend.analyst import db
from backend.analyst.evidence import draw_action
from backend.analyst.tools import Ctx, call

GAP = {
    "mmsi": "440123456",
    "gap_min": 60,
    "lost_lat": 35.0,
    "lost_lon": 129.1,
    "back_lat": 35.5,
    "back_lon": 129.1,
    "implausible": True,
}


def test_gap_becomes_line_from_lost_to_back():
    a = draw_action("r3", "find_ais_gaps", {"events": [GAP]})
    assert a == {
        "action": "draw_evidence",
        "rid": "r3",
        "kind": "gap",
        "items": [
            {"type": "gap", "from": [35.0, 129.1], "to": [35.5, 129.1], "label": "440123456 · 60분", "warn": True}
        ],
    }


def test_encounter_loiter_track():
    e = draw_action(
        "r1", "find_encounters", {"events": [{"a": "1", "b": "2", "hours": 3.5, "lat": 35.1, "lon": 129.2}]}
    )
    assert e["kind"] == "encounter" and e["items"] == [{"type": "point", "at": [35.1, 129.2], "label": "1 ↔ 2 · 3.5h"}]
    l = draw_action("r2", "find_loitering", {"events": [{"mmsi": "7", "hours": 2.0, "lat": 35.1, "lon": 129.2}]})
    assert l["kind"] == "loiter" and l["items"] == [{"type": "point", "at": [35.1, 129.2], "label": "7 · 2.0h"}]
    t = draw_action(
        "r4",
        "track_history",
        {"mmsi": "7", "points": [["2026-06-16T00:00Z", 35.0, 129.0, 9], ["2026-06-16T01:00Z", 35.1, 129.1, 9]]},
    )
    assert t["kind"] == "track" and t["items"] == [
        {"type": "line", "points": [[35.0, 129.0], [35.1, 129.1]], "label": "7"}
    ]


def test_nothing_to_draw_is_none_and_top_10():
    assert draw_action("r1", "find_ais_gaps", {"events": []}) is None
    assert draw_action("r1", "track_history", {"mmsi": "7", "points": [["t", 35.0, 129.0, 9]]}) is None
    assert draw_action("r1", "resolve_place", {"lat": 35.0}) is None
    assert len(draw_action("r1", "find_ais_gaps", {"events": [GAP] * 15})["items"]) == 10


@pytest.mark.asyncio
async def test_call_appends_draw_action(monkeypatch):
    async def fake(area, start, end, types=None):
        return {"440123456": [(1781568000.0, 35.0, 129.1, 10.0), (1781571600.0, 35.14, 129.1, 10.0)]}, {
            "440123456": "tanker"
        }

    monkeypatch.setattr(db, "fetch_tracks_typed", fake)
    c = Ctx(now=datetime(2026, 6, 16, 12, tzinfo=UTC), vessels=[], gps=[])
    r = await call(
        c,
        "find_ais_gaps",
        {"area": [34.95, 128.95, 35.15, 129.25], "start": "2026-06-16T00:00Z", "end": "2026-06-16T06:00Z"},
    )
    assert r["ok"] and [a["action"] for a in c.actions] == ["draw_evidence"] and c.actions[0]["rid"] == r["rid"]
