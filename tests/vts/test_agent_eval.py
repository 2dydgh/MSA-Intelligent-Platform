"""에이전트 효과 채점 (backend/vts/agent_eval.py) — 가짜 run"""

from datetime import datetime

import pytest

from backend.vts.agent_eval import effect, is_hit, main_guard, sample


def _ep(pair, t, sev="caution"):
    return {"pair": list(pair), "t_first": float(t), "t_last": float(t) + 60, "severity": sev, "n": 1, "first": {}}


TRUTH = [{"pair": ["1", "2"], "t_cpa": 1000.0}, {"pair": ["3", "4"], "t_cpa": 5000.0}]


def test_is_hit_window():
    assert is_hit(_ep(("1", "2"), 1000 - 600), TRUTH) and not is_hit(_ep(("1", "2"), 1000 - 3600), TRUTH)
    assert not is_hit(_ep(("5", "6"), 900), TRUTH)


def test_sample_includes_truth_hits():
    eps = [_ep(("1", "2"), 700), _ep(("3", "4"), 4800)] + [_ep((str(10 + i), str(100 + i)), i * 10) for i in range(300)]
    s = sample(eps, TRUTH, n=20, seed=0)
    assert len(s) == 20 and sum(x["hit"] for x in s) == 2  # 맞힌 에피소드는 전부(표본의 절반까지)
    assert sample(eps, TRUTH, n=20, seed=0) == s  # 같은 seed 같은 표본


def test_agent_filtered_truth_counted():
    rows = [
        {"hit": True, "verdict": "정상 작업"},
        {"hit": True, "verdict": "위험"},
        {"hit": False, "verdict": "정상 작업"},
        {"hit": False, "verdict": "모름"},
        {"hit": False, "verdict": "조사 실패"},
    ]
    e = effect(rows, n_hit=10, n_non=90, hours=10.0)
    assert e["truth_filtered"] == {"sample": 1, "of": 2, "est_share": 0.5}
    assert e["shown_per_hour_rule"] == 10.0
    assert abs(e["shown_per_hour_agent"]["est"] - (10 * 0.5 + 90 * (2 / 3)) / 10) < 1e-9
    assert e["unknown_rate"] == 0.2 and e["failed"] == 1


def test_effect_ci_brackets_estimate():
    rows = [{"hit": False, "verdict": "정상 작업" if i < 30 else "위험"} for i in range(100)]
    e = effect(rows, n_hit=0, n_non=1000, hours=100.0)
    lo, hi = e["shown_per_hour_agent"]["ci95"]
    assert lo < e["shown_per_hour_agent"]["est"] == 7.0 < hi


def test_refuses_before_18():
    with pytest.raises(SystemExit):
        main_guard(datetime(2026, 12, 11, 15, 0), force=False)
    main_guard(datetime(2026, 12, 11, 15, 0), force=True)
    main_guard(datetime(2026, 12, 11, 18, 5), force=False)
