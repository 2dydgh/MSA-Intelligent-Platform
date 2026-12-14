"""충돌 조사 질문과 판정 읽기 (backend/vts/verdict.py)"""

from backend.vts.verdict import collision_question, parse_verdict

RISK = {
    "ship_a": {
        "mmsi": "440111111",
        "name": "A MARU",
        "type": "cargo",
        "lat": 35.0,
        "lng": 129.1,
        "sog": 12.0,
        "cog": 0.0,
    },
    "ship_b": {"mmsi": "440222222", "name": "", "type": "tug", "lat": 35.02, "lng": 129.1, "sog": 8.0, "cog": 180.0},
    "tcpa_min": 6.5,
    "dcpa_nm": 0.12,
    "current_dist_nm": 1.2,
    "severity": "danger",
    "encounter": "head-on",
}


def test_parse_each_verdict():
    assert parse_verdict("판정: 위험\n근거…") == "위험"
    assert parse_verdict("**판정: 정상 작업**\n예인선") == "정상 작업"
    assert parse_verdict("판정：모름") == "모름"
    assert parse_verdict("앞말\n판정 : 정상작업") == "정상 작업"


def test_missing_line_is_unknown():
    assert parse_verdict("위험해 보입니다") == "모름"
    assert parse_verdict("판정: 아마 괜찮음") == "모름"
    assert parse_verdict("") == "모름"


def test_question_contains_facts_and_format():
    q = collision_question(RISK)
    for s in (
        "440111111",
        "440222222",
        "0.12",
        "6.5",
        "head-on",
        "danger",
        "pair_context",
        "판정: 위험",
        "판정: 정상 작업",
        "판정: 모름",
    ):
        assert s in q
