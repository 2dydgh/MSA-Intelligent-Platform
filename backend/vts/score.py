"""채점 — 정답(실제 근접)을 경보 에피소드가 최근접 몇 분 전에 잡았나, 그러려고 시간당 몇 번 울렸나.

매칭: 같은 쌍 · 첫 경보가 최근접 30분 전~min_lead 분 전 사이. 30분보다 앞선 경보는 다른 조우로 본다.
정상 작업 근접(예인선·정박지)은 탐지율에 넣지 않고, 그 위에 울린 경보 수만 따로 보고.
"""

from dataclasses import asdict

import numpy as np

WINDOW_S = 30 * 60


def _hits(eps_by_pair: dict, ev: dict) -> list[float]:
    """이 사건 전에 울린(30분 안) 에피소드들의 선행 시간(분)"""
    return [
        (ev["t_cpa"] - e["t_first"]) / 60
        for e in eps_by_pair.get(tuple(ev["pair"]), ())
        if ev["t_cpa"] - WINDOW_S <= e["t_first"] <= ev["t_cpa"]
    ]


def score(eps: list[dict], truth: list[dict], normal: list[dict], hours: float, min_lead_min: float = 5.0) -> dict:
    by_pair: dict = {}
    for e in eps:
        by_pair.setdefault(tuple(e["pair"]), []).append(e)
    leads, missed, c5, c10 = [], [], 0, 0
    for ev in truth:
        h = _hits(by_pair, ev)
        best = max(h) if h else None
        if best is not None and best >= min_lead_min:
            c5 += 1
            leads.append(best)
        else:
            missed.append({"pair": list(ev["pair"]), "t_cpa": ev["t_cpa"]})
        c10 += best is not None and best >= 10
    n = len(truth)
    q = np.percentile(leads, [25, 50, 75]).tolist() if leads else [None] * 3
    return {
        "n_truth": n,
        "recall": c5 / n if n else None,
        "recall_10": c10 / n if n else None,
        "alarms_per_hour": len(eps) / hours if hours else None,
        "lead_min": {"q1": q[0], "median": q[1], "q3": q[2]},
        "n_normal": len(normal),
        "alarms_on_normal": sum(bool(_hits(by_pair, ev)) for ev in normal),
        "missed": missed,
    }


def sweep(eps_by_rule: dict, truth: list[dict], normal: list[dict], hours: float) -> list[dict]:
    rows = []
    for rule, eps in eps_by_rule.items():
        s = score(eps, truth, normal, hours)
        rows.append({"rule": asdict(rule), **{k: s[k] for k in ("recall", "recall_10", "alarms_per_hour", "lead_min")}})
    return rows


def pick(rows: list[dict], budget: float = 30) -> dict | None:
    ok = [
        r
        for r in rows
        if r["alarms_per_hour"] is not None and r["alarms_per_hour"] <= budget and r["recall"] is not None
    ]
    return max(ok, key=lambda r: (r["recall"], -r["alarms_per_hour"])) if ok else None
