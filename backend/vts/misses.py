"""놓친 근접의 이유 — 정답(실제 근접)마다, 5분 전 경보가 나왔어야 할 구간(최근접 10~5분 전)에서
충돌 규칙의 어느 단계에서 쌍이 떨어졌는지 센다. 경보 쪽과 같게 '그 시각까지 받은 마지막 보고'로 본다.

  CUDA_VISIBLE_DEVICES= nice -n 19 uv run python -m backend.vts.misses      # var/vts/backtest.json 의 기준·정답을 읽음
결과 var/vts/misses.json — 이유별 건수, 방향 전환·속도 변화·보고 간격 표시(잡은 것과 비교)
"""

import argparse
import asyncio
import json
from collections import Counter
from datetime import UTC, datetime
from pathlib import Path

from backend.services import collision_analyzer as ca
from backend.services import land_filter

from .alarms import Rule
from .frames import frames

LEAD = (10 * 60, 5 * 60)  # 이 구간 안에 경보가 나와야 '5분 전 탐지'


def stage(a: dict | None, b: dict | None, rule: Rule) -> str:
    """두 배의 한 시각 — 규칙 단계 순서대로 처음 걸린 곳"""
    if a is None or b is None:
        return "보고 공백"
    if a["sog"] < ca.MIN_SOG_KTS or b["sog"] < ca.MIN_SOG_KTS:
        return "2노트 미만"
    dist = ca._haversine_nm(a["lat"], a["lng"], b["lat"], b["lng"])
    if dist > ca.PROXIMITY_NM:
        return "5해리 밖"
    if land_filter.is_land_between(a["lat"], a["lng"], b["lat"], b["lng"]):
        return "육지 차폐"
    if not ca._is_collision_candidate(a["lat"], a["lng"], a["sog"], a["cog"], b["lat"], b["lng"], b["sog"], b["cog"]):
        return "접근 아님(멀어지거나 비껴감)"
    tcpa, dcpa = ca._compute_tcpa_dcpa(a["lat"], a["lng"], a["sog"], a["cog"], b["lat"], b["lng"], b["sog"], b["cog"])
    cls = ca._get_pair_class(a, b)
    if tcpa < ca.TCPA_MIN_MIN or tcpa > ca.CLASS_THRESHOLDS[cls]["tcpa_max"]:
        return "TCPA 범위 밖"
    if dist > 2.0 and dcpa > dist * 0.5:
        return "멀리서 DCPA 큼"
    if tcpa > rule.tcpa_max:
        return "TCPA 상한 넘음"
    enc = ca._classify_encounter(a["cog"], b["cog"])
    pair = {
        "ship_a": a,
        "ship_b": b,
        "tcpa_min": tcpa,
        "dcpa_nm": dcpa,
        "current_dist_nm": dist,
        "encounter": enc,
        "pair_class": cls,
    }
    if ca.analyze_distance_risks([pair]):
        if rule.k == 1.0 or ca.analyze_distance_risks(
            [pair],
            {
                c: {n: (v * rule.k if n.startswith("dcpa") else v) for n, v in th.items()}
                for c, th in ca.CLASS_THRESHOLDS.items()
            },
        ):
            return "경보 조건 충족"
        return "DCPA 기준 넘음(배율 때문)"
    return "DCPA 기준 넘음"


def _turn(v0: dict | None, v1: dict | None) -> float | None:
    return None if v0 is None or v1 is None else abs((v1["cog"] - v0["cog"] + 180) % 360 - 180)


async def main(a):
    from .backtest import _day

    bt = json.loads(Path(a.backtest).read_text())
    rule = Rule(**bt["pick"]["rule"])
    eps = {}
    for e in bt["pick_episodes"]:
        eps.setdefault(tuple(sorted(e["pair"])), []).append(e["t_first"])
    by_day: dict[str, list] = {}
    for ev in bt["truth"]:
        by_day.setdefault(datetime.fromtimestamp(ev["t_cpa"], tz=UTC).strftime("%Y-%m-%d"), []).append(ev)
    rows = []
    for day, evs in sorted(by_day.items()):
        got = await _day(datetime.fromisoformat(day).replace(tzinfo=UTC))
        if not got:
            continue
        tracks, kinds = got
        want = {m for ev in evs for m in ev["pair"]}
        sub = {m: p for m, p in tracks.items() if m in want}
        t0 = datetime.fromisoformat(day).replace(tzinfo=UTC).timestamp()

        def work(sub=sub, kinds=kinds, t0=t0, evs=evs):  # 이번 날 값을 묶어 스레드로 넘긴다
            fr = {t: {v["mmsi"]: v for v in vs} for t, vs in frames(sub, kinds, t0 - 900, t0 + 86400, 30, interp=False)}
            out = []
            for ev in evs:
                m1, m2 = ev["pair"]
                ts = [t for t in fr if ev["t_cpa"] - LEAD[0] <= t <= ev["t_cpa"] - LEAD[1]]
                lead = max(
                    [
                        (ev["t_cpa"] - x) / 60
                        for x in eps.get(tuple(sorted(ev["pair"])), [])
                        if ev["t_cpa"] - 1800 <= x <= ev["t_cpa"]
                    ],
                    default=None,
                )
                st = Counter(stage(fr[t].get(m1), fr[t].get(m2), rule) for t in ts)
                f0, f1 = (
                    fr.get(ts[0], {}) if ts else {},
                    fr.get(max((t for t in fr if t <= ev["t_cpa"]), default=None), {}),
                )
                turns = [_turn(f0.get(m), f1.get(m)) for m in (m1, m2)]
                dsog = [
                    None if f0.get(m) is None or f1.get(m) is None else abs(f1[m]["sog"] - f0[m]["sog"])
                    for m in (m1, m2)
                ]
                gaps = [
                    max(
                        (p[0] - q[0] for q, p in zip(sub[m], sub[m][1:]) if ev["t_cpa"] - 900 <= p[0] <= ev["t_cpa"]),
                        default=None,
                    )
                    if m in sub
                    else None
                    for m in (m1, m2)
                ]
                out.append(
                    {
                        "pair": [m1, m2],
                        "t_cpa": ev["t_cpa"],
                        "min_nm": ev["min_nm"],
                        "lat": ev["lat"],
                        "lon": ev["lon"],
                        "kinds": [kinds.get(m1, "unknown"), kinds.get(m2, "unknown")],
                        "outcome": "5분+ 전 경보"
                        if lead is not None and lead >= 5
                        else "늦은 경보"
                        if lead is not None
                        else "경보 없음",
                        "lead_min": lead,
                        "stage": st.most_common(1)[0][0] if st else "구간 프레임 없음",
                        "stages": dict(st),
                        "max_turn_deg": max((x for x in turns if x is not None), default=None),
                        "max_sog_change_kn": max((x for x in dsog if x is not None), default=None),
                        "max_report_gap_s": max((x for x in gaps if x is not None), default=None),
                    }
                )
            return out

        rows += await asyncio.to_thread(work)
        print(day, len(evs), flush=True)

    def share(xs, f):
        xs = [x for x in xs if f(x) is not None]
        return None if not xs else round(sum(bool(f(x)) for x in xs) / len(xs), 3)

    summary = {}
    for oc in ("5분+ 전 경보", "늦은 경보", "경보 없음"):
        xs = [r for r in rows if r["outcome"] == oc]
        summary[oc] = {
            "n": len(xs),
            "stage": Counter(r["stage"] for r in xs).most_common(),
            "turn_over_30deg": share(xs, lambda r: None if r["max_turn_deg"] is None else r["max_turn_deg"] > 30),
            "sog_change_over_3kn": share(
                xs, lambda r: None if r["max_sog_change_kn"] is None else r["max_sog_change_kn"] > 3
            ),
            "report_gap_over_2min": share(
                xs, lambda r: None if r["max_report_gap_s"] is None else r["max_report_gap_s"] > 120
            ),
        }
    res = {
        "dataset": bt["dataset"],
        "rule": bt["pick"]["rule"],
        "window": "최근접 10~5분 전 프레임(마지막 보고 위치)",
        "turn_def": "최근접 10분 전과 최근접 시각의 침로 차이(둘 중 큰 쪽)",
        "summary": summary,
        "rows": rows,
    }
    Path(a.out).write_text(json.dumps(res, ensure_ascii=False))
    print(json.dumps(summary, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--backtest", default="var/vts/backtest.json")
    ap.add_argument("--out", default="var/vts/misses.json")
    asyncio.run(main(ap.parse_args()))
