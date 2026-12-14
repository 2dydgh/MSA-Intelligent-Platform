"""끊김 보고의 근거 사실·직전/직후 항적 — backend/analyst/evidence.py gap_context (순수 함수)"""

from datetime import UTC, datetime

from backend.analyst.evidence import focus_action, gap_context

LOST = datetime(2026, 12, 10, 1, 0, tzinfo=UTC).timestamp()
BACK = LOST + 40 * 60


def ev(**kw):
    e = {
        "mmsi": "111",
        "lost_time": "2026-12-10T01:00Z",
        "back_time": "2026-12-10T01:40Z",
        "gap_min": 40,
        "dist_km": 2.0,
        "required_kn": 1.6,
        "implausible": False,
        "witnessed": True,
        "lost_lat": 35.0,
        "lost_lon": 129.0,
        "back_lat": 35.018,
        "back_lon": 129.0,
    }
    e.update(kw)
    return e


def north_track():
    """북쪽으로 10노트 — 끊기기 직전 30분 + 다시 잡힌 뒤 30분(+ 창 밖 점 하나씩)"""
    deg_per_min = 10 / 60 / 60  # 10노트 = 분당 1/6 해리 = 위도 1/360 도
    before = [(LOST - m * 60, 35.0 - m * deg_per_min, 129.0, 10.0) for m in (50, 20, 10, 0)]
    after = [(BACK + m * 60, 35.018 + m * deg_per_min, 129.0, 10.0) for m in (0, 10, 20, 50)]
    return before + after


def test_same_course_and_slowdown_facts():
    c = gap_context(ev(), north_track())
    assert len(c["before"]) == 3 and len(c["after"]) == 3  # 30분 창 밖 점은 뺀다
    text = "\n".join(c["facts"])
    assert "필요 속력 1.6노트" in text and "가능한 속력" in text
    assert "다른 배는 계속 수신됨" in text
    assert "가던 길 그대로" in text
    assert "느려지거나 멈췄거나" in text
    assert c["pre_track"][-1] == list(
        north_track()[3]
    )  # 사라진 순간 점 [t, lat, lon, 노트]                             # 직전 10노트 → 끊긴 동안 1.6노트


def test_reversed_course_and_unwitnessed():
    c = gap_context(ev(back_lat=34.98, witnessed=False, required_kn=1.6), north_track())
    text = "\n".join(c["facts"])
    assert "반대쪽" in text and "수신 공백일 수 있음" in text


def test_no_track_says_so():
    c = gap_context(ev(implausible=True, required_kn=80.0), [])
    text = "\n".join(c["facts"])
    assert "불가능" in text and "직전 30분 항적 없음" in text
    assert c["before"] == [] and c["after"] == []


def test_focus_draws_gap_and_short_tracks():
    c = gap_context(ev(), north_track())
    items = focus_action("gap", ev(), c)["items"]
    assert [i["type"] for i in items] == ["gap", "line", "line"]
    assert items[1]["points"][-1] == [35.0, 129.0]  # 직전 항적은 사라진 곳에서 끝난다
    assert focus_action("gap", ev())["items"][0]["type"] == "gap"  # 항적 없으면 예전 그대로
