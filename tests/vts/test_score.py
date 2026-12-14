"""채점·곡선 (backend/vts/score.py)"""

from backend.vts.alarms import Rule
from backend.vts.score import pick, score, sweep


def _ep(pair, t_first, sev="warning"):
    return {
        "pair": pair,
        "t_first": float(t_first),
        "t_last": float(t_first) + 60,
        "severity": sev,
        "n": 1,
        "first": {},
    }


def _ev(pair, t_cpa):
    return {"pair": pair, "t_cpa": float(t_cpa), "min_nm": 0.2, "lat": 35.0, "lon": 129.0}


def test_recall_counts_only_lead_over_5min():
    truth = [_ev(("1", "2"), 1000), _ev(("3", "4"), 1000)]
    eps = [_ep(("1", "2"), 1000 - 8 * 60), _ep(("3", "4"), 1000 - 2 * 60), _ep(("5", "6"), 0)]
    s = score(eps, truth, [], hours=1.0)
    assert s["recall"] == 0.5 and s["recall_10"] == 0.0 and s["alarms_per_hour"] == 3.0 and s["n_truth"] == 2
    assert s["missed"] == [{"pair": ["3", "4"], "t_cpa": 1000.0}] and s["lead_min"]["median"] == 8.0


def test_alarm_long_before_doesnt_count():
    s = score([_ep(("1", "2"), 1000 - 45 * 60)], [_ev(("1", "2"), 1000)], [], hours=1.0)
    assert s["recall"] == 0.0  # 30분보다 앞선 경보는 다른 조우로 본다


def test_normal_matched_alarms_reported_not_in_recall():
    s = score([_ep(("1", "2"), 0)], [], [_ev(("1", "2"), 600)], hours=1.0)
    assert s["n_truth"] == 0 and s["recall"] is None and s["n_normal"] == 1 and s["alarms_on_normal"] == 1


def test_pick_respects_budget():
    rows = [
        {"rule": {"k": 1.0, "tcpa_max": 20}, "recall": 0.9, "alarms_per_hour": 50},
        {"rule": {"k": 0.6, "tcpa_max": 15}, "recall": 0.7, "alarms_per_hour": 25},
        {"rule": {"k": 0.4, "tcpa_max": 10}, "recall": 0.5, "alarms_per_hour": 10},
    ]
    assert pick(rows, budget=30)["rule"] == {"k": 0.6, "tcpa_max": 15}
    assert pick([rows[0]], budget=30) is None


def test_sweep_rows_per_rule():
    eps = {Rule(1.0, 20): [_ep(("1", "2"), 0)], Rule(0.5, 20): []}
    rows = sweep(eps, [_ev(("1", "2"), 600)], [], hours=2.0)
    assert [(r["rule"], r["recall"], r["alarms_per_hour"]) for r in rows] == [
        ({"k": 1.0, "tcpa_max": 20}, 1.0, 0.5),
        ({"k": 0.5, "tcpa_max": 20}, 0.0, 0.0),
    ]
