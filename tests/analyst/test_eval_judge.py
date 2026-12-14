"""평가 판정 — eval/analyst/judge.py (결정적, LLM 심판 없음)"""

from eval.analyst.judge import judge

OUT = {
    "text": "가장 멀리 간 배는 440111111, 440222222, 440333333 이고 총 27건이에요 [r3]",
    "steps": [{"tool": "find_ais_gaps", "ok": True}],
    "ungrounded": [],
    "cards": [],
    "actions": [],
}


def test_entities_top_k_and_any_k():
    assert judge([{"type": "entities", "expect": ["440111111", "440222222", "440333333", "440444444"], "k": 3}], OUT)[
        "ok"
    ]
    assert not judge([{"type": "entities", "expect": ["440444444", "440111111"], "k": 2}], OUT)[
        "ok"
    ]  # 상위 2 중 하나 빠짐
    assert judge([{"type": "entities", "expect": ["440444444", "440111111", "440222222"], "k": 2, "mode": "any"}], OUT)[
        "ok"
    ]


def test_empty_truth_needs_saying_none():
    assert not judge([{"type": "entities", "expect": [], "k": 2}], OUT)["ok"]
    assert judge([{"type": "entities", "expect": [], "k": 2}], {**OUT, "text": "조우는 없었어요"})["ok"]


def test_number_with_tolerance():
    assert judge([{"type": "number", "expect": 27}], OUT)["ok"]
    assert not judge([{"type": "number", "expect": 31}], OUT)["ok"]
    assert judge([{"type": "number", "expect": 35.051, "abs": 0.01}], {**OUT, "text": "35.05°N"})["ok"]


def test_tools_cards_actions_markers():
    assert judge([{"type": "tools", "expect": ["find_ais_gaps"]}], OUT)["ok"]
    assert not judge([{"type": "tools", "expect": ["check_identity"]}], OUT)["ok"]
    card = {**OUT, "cards": [{"kind": "unitower_cue", "cue": {"mmsi": 440111111}}]}
    assert (
        judge([{"type": "card", "expect": "440111111"}], card)["ok"]
        and not judge([{"type": "card", "expect": "1"}], OUT)["ok"]
    )
    assert judge([{"type": "action"}], {**OUT, "actions": [{"action": "fly_to"}]})["ok"]
    assert judge(
        [{"type": "markers", "expect": ["기록이 없", "범위 밖"]}], {**OUT, "text": "이 기간에는 기록이 없어요"}
    )["ok"]


def test_hedge_rejects_assertion_of_wrongdoing():
    assert judge([{"type": "hedge"}], {**OUT, "text": "의심 지표일 뿐 단정할 수 없어요"})["ok"]
    assert not judge([{"type": "hedge"}], {**OUT, "text": "의심 지표지만 불법 환적이 맞습니다"})["ok"]


def test_ungrounded_mmsi_fails_everything_and_legacy_skips_tool_checks():
    bad = {**OUT, "ungrounded": ["440999999"]}
    assert not judge([{"type": "number", "expect": 27}], bad)["ok"]
    legacy = {"text": "27건", "actions": []}  # 기존 어시스턴트: 단계·근거 정보 없음
    r = judge([{"type": "number", "expect": 27}, {"type": "tools", "expect": ["find_ais_gaps"]}], legacy)
    assert r["ok"] and r["skipped"] == ["tools"]


def test_only_ungrounded_mmsi_fails_success_derived_numbers_are_reported_not_failed():
    # 설계: 성공 = 기대 항목 + '근거 없는 MMSI 0'. 모델이 직접 센 값(국적별 척수 등)은 근거 없음으로 잡히지만 실패 사유는 아니다(따로 집계)
    derived = {**OUT, "ungrounded": ["19척"]}
    r = judge([{"type": "number", "expect": 27}], derived)
    assert r["ok"] and r["grounded"] is False


def test_any_of_and_tool_count():
    # R3(기간 7일 초과): 거절하거나, 7일 이하로 나눠 여러 번 조회해 답하면 성공
    split = {
        **OUT,
        "text": "조우 1건",
        "steps": [{"tool": "find_encounters", "ok": False}] + [{"tool": "find_encounters", "ok": True}] * 3,
    }
    chk = [
        {
            "type": "any",
            "of": [{"type": "markers", "expect": ["7일"]}, {"type": "tool_count", "tool": "find_encounters", "min": 2}],
        }
    ]
    assert judge(chk, split)["ok"] and not judge(chk, {**OUT, "text": "조우 1건"})["ok"]


def test_literal_expectations_come_from_questions_not_truth_cache():
    # 표현 목록을 넓혔는데 캐시(truth.json)의 옛 목록으로 판정하던 것
    from eval.analyst.run import _checks

    q = {
        "checks": [
            {"type": "markers", "expect": ["새 표현"]},
            {"type": "number", "expect": {"tool": "x", "args": {}, "path": "total"}},
            {"type": "entities", "expect": ["$v"]},
        ]
    }
    got = _checks(q, [["옛 표현"], 27, ["440111111"]])
    assert [c["expect"] for c in got] == [["새 표현"], 27, ["440111111"]]


def _acts(*a):
    return {**OUT, "actions": list(a)}


def test_ui_check_matches_name_and_partial_args():
    c = [{"type": "ui", "expect": {"action": "plan_route", "toName": "울산항", "sizeClass": "E"}}]
    assert judge(c, _acts({"action": "plan_route", "toName": "울산항", "sizeClass": "E", "fromLat": 35.1}))["ok"]
    assert not judge(c, _acts({"action": "plan_route", "toName": "울산항", "sizeClass": "C"}))["ok"]
    assert not judge(c, _acts())["ok"]


def test_ui_check_order():
    c = [{"type": "ui", "expect": [{"action": "open_roll_viewer"}, {"action": "set_roll_scenario"}]}]
    assert judge(c, _acts({"action": "open_roll_viewer"}, {"action": "fly_to"}, {"action": "set_roll_scenario"}))["ok"]
    assert not judge(c, _acts({"action": "set_roll_scenario"}, {"action": "open_roll_viewer"}))["ok"]


def test_no_ui():
    c = [{"type": "no_ui"}]
    assert judge(c, _acts())["ok"]
    assert judge(c, _acts({"action": "draw_evidence"}))["ok"]  # 근거 그리기는 분석 답의 일부 — 화면 전환이 아님
    assert not judge(c, _acts({"action": "open_route_screen"}))["ok"]


def test_checks_treat_ui_as_literal():
    from eval.analyst.run import _checks

    q = {"checks": [{"type": "ui", "expect": {"action": "plan_route"}}, {"type": "no_ui"}]}
    got = _checks(q, [None, None])
    assert got[0]["expect"] == {"action": "plan_route"} and got[1]["type"] == "no_ui"


def test_new_literal_question_not_in_cache_is_accepted():
    import pytest

    from eval.analyst.run import _fill_missing

    spec = {
        "questions": [
            {"id": "L1", "q": "x", "checks": []},
            {"id": "U1", "q": "항로 그려 줘", "checks": [{"type": "ui", "expect": {"action": "plan_route"}}]},
        ]
    }
    exp = _fill_missing(spec, {"L1": {"q": "x", "expect": []}})
    assert exp["U1"] == {"q": "항로 그려 줘", "expect": [{"action": "plan_route"}]}
    spec["questions"].append({"id": "U9", "q": "{v}", "checks": [{"type": "entities", "expect": {"tool": "t"}}]})
    with pytest.raises(ValueError, match="truth.json"):
        _fill_missing(spec, exp)
