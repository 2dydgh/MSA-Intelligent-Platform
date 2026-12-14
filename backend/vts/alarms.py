"""과거 프레임에서 지금 충돌 규칙(collision_analyzer)을 그대로 재연 → 경보, 그리고 같은 쌍 경보를 에피소드로 묶기.

기준 조정은 두 숫자: k(모든 DCPA 기준에 곱함)·tcpa_max(분, 넘으면 버림). 실시간 규칙은 Rule() = 지금과 같음.
"""

from dataclasses import dataclass

from backend.services import collision_analyzer as ca

_SEV = {"danger": 0, "caution": 1, "warning": 2}


@dataclass(frozen=True)
class Rule:
    k: float = 1.0
    tcpa_max: float = 20.0


def _scaled(k: float) -> dict:
    return {
        c: {n: (v * k if n.startswith("dcpa") else v) for n, v in th.items()} for c, th in ca.CLASS_THRESHOLDS.items()
    }


def apply_rule(pairs: list[dict], rule: Rule) -> list[dict]:
    th = ca.CLASS_THRESHOLDS if rule.k == 1.0 else _scaled(rule.k)
    return [r for r in ca.analyze_distance_risks(pairs, th) if r["tcpa_min"] <= rule.tcpa_max]


def pairs_at(vessels: list[dict]) -> list[dict]:
    """한 프레임의 근접 쌍(기하 계산까지) — 기준과 무관해 여러 Rule 이 나눠 쓴다"""
    ca._reset_pair_cache_for_test()  # 실시간용 위치 캐시가 과거 프레임 사이에 섞이지 않게
    return ca._build_proximity_pairs(vessels)


def tag(t: float, risks: list[dict]) -> list[dict]:
    return [
        {
            "t": t,
            "pair": tuple(sorted((r["ship_a"]["mmsi"], r["ship_b"]["mmsi"]))),
            "severity": r["severity"],
            "risk": r,
        }
        for r in risks
    ]


def rule_alarms(frame_iter, rule: Rule) -> list[dict]:
    out = []
    for t, vs in frame_iter:
        out.extend(tag(t, apply_rule(pairs_at(vs), rule)))
    return out


def episodes(alarms: list[dict], gap_s: float = 600) -> list[dict]:
    open_: dict[tuple, dict] = {}
    done = []
    for a in sorted(alarms, key=lambda a: a["t"]):
        e = open_.get(a["pair"])
        if e is not None and a["t"] - e["t_last"] > gap_s:
            done.append(e)
            e = None
        if e is None:
            open_[a["pair"]] = {
                "pair": a["pair"],
                "t_first": a["t"],
                "t_last": a["t"],
                "severity": a["severity"],
                "n": 1,
                "first": a["risk"],
            }
            continue
        e["t_last"], e["n"] = a["t"], e["n"] + 1
        if _SEV[a["severity"]] < _SEV[e["severity"]]:
            e["severity"] = a["severity"]
    done.extend(open_.values())
    return sorted(done, key=lambda e: e["t_first"])
