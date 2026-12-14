"""확인된 끊김 보고 → 수색 재현 사건 (backend/analyst/cases.py)"""

from backend.analyst.cases import case_from_report

EV = {
    "mmsi": "1",
    "lost_time": "2026-12-10T01:00Z",
    "back_time": "2026-12-10T01:44Z",
    "gap_min": 44,
    "dist_km": 4.35,
    "required_kn": 3.2,
    "implausible": False,
    "lost_lat": 1.275,
    "lost_lon": 104.082,
    "back_lat": 1.313,
    "back_lon": 104.071,
}


def rep(**kw):
    r = {
        "id": "L3",
        "kind": "gap",
        "area": "싱가포르 해협",
        "mmsi": ["1"],
        "at": "2026-12-10T01:00Z",
        "status": "confirmed",
        "answer": {"actions": []},
    }
    r.update(kw)
    return r


def test_case_from_new_report_uses_event():
    c = case_from_report(rep(event=EV, pre_track=[[1.0, 1.2, 104.0, 9.0]]), "live")
    assert c["report_id"] == "L3" and c["split"] == "live" and c["excluded"] is None and c["area"] == "싱가포르 해협"
    assert (c["lost_lat"], c["back_lon"], c["gap_min"], c["back_time"]) == (1.275, 104.071, 44, "2026-12-10T01:44Z")
    assert c["implausible"] is False and c["pre_track"] == [[1.0, 1.2, 104.0, 9.0]] and c["mmsi"] == "1"


def test_case_from_old_report_uses_focus_item():
    focus = {
        "action": "draw_evidence",
        "rid": "focus",
        "kind": "gap",
        "items": [{"type": "gap", "from": [35.0, 129.0], "to": [35.1, 129.0], "label": "1 · 57분", "warn": False}],
    }
    c = case_from_report(rep(id="w4", answer={"actions": [focus]}), "replay")
    assert (c["lost_lat"], c["back_lat"], c["gap_min"]) == (35.0, 35.1, 57)
    assert c["back_time"] == "2026-12-10T01:57Z" and c["implausible"] is False and c["split"] == "replay"
    assert c["pre_track"] == [] and c["excluded"] is None


def test_case_without_coords_is_excluded():
    assert case_from_report(rep(), "live")["excluded"] == "사건 좌표 없음"


def test_case_with_bad_time_is_excluded_not_crash():
    focus = {
        "action": "draw_evidence",
        "rid": "focus",
        "kind": "gap",
        "items": [{"type": "gap", "from": [35.0, 129.0], "to": [35.1, 129.0], "label": "1 · 57분"}],
    }
    c = case_from_report(rep(id="w5", at="2026-12-10 01:00", answer={"actions": [focus]}), "replay")
    assert c["excluded"] == "사건 좌표 없음"


TR = {"t0": "x", "dt": 10.0, "drones": [[[1, 2]]], "target": [[1, 2]], "found_step": None}


def test_slim_drops_traces_keeps_results():
    from backend.analyst.cases import slim

    r = rep(
        search={"model": "a", "excluded": None, "methods": {"확장 사각": {"found": False, "min": None, "trace": TR}}}
    )
    s = slim(r)
    assert s["search"]["methods"]["확장 사각"] == {"found": False, "min": None} and s["search"]["model"] == "a"
    assert r["search"]["methods"]["확장 사각"]["trace"] is TR  # 원본은 그대로
    assert slim(rep()) == rep()


def test_search_counts_confirmed_live_gaps_only():
    from backend.analyst.cases import search_counts

    s = lambda f: {"excluded": None, "methods": {"확장 사각": {"found": f, "min": 1.0 if f else None}}}
    reps = [
        rep(id="L1", search=s(True)),
        rep(id="L2", search=s(False)),
        rep(id="L3", status="dismissed", search=s(True)),  # 기각된 보고는 빼고
        rep(id="L4", search={"excluded": "x", "methods": {}}),
        rep(id="L5"),
    ]  # 제외·대기도 빼고
    assert search_counts(reps) == {"n": 2, "methods": {"확장 사각": {"k": 1, "n": 2}}}
    assert search_counts([]) == {"n": 0, "methods": {}}


def test_older_report_uses_ai_gap_item_for_its_own_ship():
    """포커스가 생기기 전 보고 — AI 가 그린 끊김 목록에서 보고 배(MMSI)의 항목만 쓴다"""
    drawn = {
        "action": "draw_evidence",
        "rid": "r7",
        "kind": "gap",
        "items": [
            {"type": "gap", "from": [9.0, 9.0], "to": [9.1, 9.0], "label": "2 · 30분"},
            {"type": "gap", "from": [1.21, 103.93], "to": [1.18, 103.87], "label": "1 · 46분", "warn": False},
        ],
    }
    c = case_from_report(rep(id="L2", answer={"actions": [drawn]}), "live")
    assert (c["lost_lat"], c["back_lon"], c["gap_min"], c["excluded"]) == (1.21, 103.87, 46, None)
    other = case_from_report(rep(id="L1", mmsi=["3"], answer={"actions": [drawn]}), "live")
    assert other["excluded"] == "사건 좌표 없음"  # 남의 배 항목은 안 씀
