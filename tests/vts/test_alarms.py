"""규칙 경보 재연과 쌍 에피소드 (backend/vts/alarms.py)"""

from backend.services.collision_analyzer import CLASS_THRESHOLDS, analyze_distance_risks
from backend.vts.alarms import Rule, apply_rule, episodes, rule_alarms


def _ship(m, cog=0.0):
    return {"mmsi": m, "lat": 34.95, "lng": 129.15, "sog": 10.0, "cog": cog, "name": m, "type": "cargo"}


def _pair(dcpa, tcpa=5.0, enc="crossing"):
    return {
        "ship_a": _ship("1"),
        "ship_b": _ship("2", 90.0),
        "tcpa_min": tcpa,
        "dcpa_nm": dcpa,
        "current_dist_nm": 2.0,
        "encounter": enc,
        "pair_class": "AA",
    }


def _strip(rs):
    return [{k: v for k, v in r.items() if k != "ts"} for r in rs]


def test_default_thresholds_unchanged():
    ps = [_pair(0.3), _pair(0.6), _pair(0.9), _pair(1.2)]
    assert _strip(analyze_distance_risks(ps)) == _strip(analyze_distance_risks(ps, CLASS_THRESHOLDS))
    assert [r["severity"] for r in analyze_distance_risks(ps)] == ["danger", "caution", "warning"]


def test_k_scales_dcpa_and_tcpa_cap():
    assert len(apply_rule([_pair(0.6)], Rule())) == 1
    assert apply_rule([_pair(0.6)], Rule(k=0.5)) == []  # AA 주의 기준 1.0 해리 × 0.5 → 0.6 은 빠짐
    assert apply_rule([_pair(0.3, tcpa=12.0)], Rule(tcpa_max=10.0)) == []


def test_rule_alarms_on_converging_frames():
    V = 10 * 0.514444 / 111320
    fr = [
        (
            float(t),
            [
                {**_ship("1"), "lat": 34.95 + V * t, "cog": 0.0},
                {**_ship("2"), "lat": 34.95 + V * 400, "lng": 129.15 + 0.004, "cog": 180.0},
            ],
        )
        for t in (0, 30)
    ]
    al = rule_alarms(iter(fr), Rule())
    assert al and al[0]["t"] == 0.0 and al[0]["pair"] == ("1", "2") and "severity" in al[0]


def test_episodes_merge_and_split():
    a = lambda t, sev="warning": {"t": float(t), "pair": ("1", "2"), "severity": sev, "risk": {"dcpa_nm": 0.5}}
    eps = episodes([a(0), a(10, "danger"), a(20)])
    assert len(eps) == 1 and eps[0]["severity"] == "danger" and eps[0]["n"] == 3 and eps[0]["t_first"] == 0.0
    assert eps[0]["first"] == {"dcpa_nm": 0.5} and eps[0]["t_last"] == 20.0
    assert len(episodes([a(0), a(20 + 660)])) == 2
