"""6주 이력 채점 CLI — 부산 관제 해역에서 지금 충돌 규칙을 과거 30초마다 재연해, 실제 근접을 몇 분 전에 몇 % 잡나.

  CUDA_VISIBLE_DEVICES= nice -n 19 uv run --with matplotlib python -m backend.vts.backtest --out var/vts/backtest.json
  (--start/--end 없으면 DB 의 첫날~마지막날. 그림은 matplotlib 이 있을 때만 var/vts/curve.png)

DB 는 읽기만(분석 DB 풀, 읽기 전용 트랜잭션). 하루씩 읽고 하루씩 버린다(메모리).
"""

import argparse
import asyncio
import json
import time
from datetime import UTC, datetime, timedelta
from itertools import product
from pathlib import Path

from backend.analyst import db

from . import anchorages as anc
from .alarms import Rule, apply_rule, episodes, pairs_at, tag
from .frames import INNER_BASIN, VTS_BOX, frames, in_basin, pair_mid
from .score import pick, score, sweep
from .truth import close_approaches, split_normal

KS = (0.4, 0.6, 0.8, 1.0, 1.2, 1.5)
TCPAS = (6.0, 10.0, 15.0, 20.0)
NOTES = [
    "관제 해역은 부산 북항·신항 접근 해역 근사 상자(공식 VTS 구역 아님)",
    "북항 안쪽(INNER_BASIN 상자)은 감시하지 않음 — 정답·경보 둘 다 뺌(항만 작업선 근접이 일상)",
    "AIS 등급 정보가 이력에 없어 모두 A 로 보고 AA 기준 적용",
    "침로는 이력 점(약 30초 간격)에서 계산 — 실시간 규칙과 완전히 같지 않음",
    "기상은 과거값이 없어 채점에 쓰지 않음",
    "하루 단위로 끊어 읽어 자정을 걸친 사건은 둘로 나뉠 수 있음",
    "정박지는 6주 이력의 하루별 저속 장기 체류 군집(데이터로 만든 근사) — 에이전트 재생 채점도 같은 파일을 써 미래 날짜가 조금 섞임",
    "경보는 그 시각까지 받은 마지막 보고 위치로(실시간과 같게), 정답은 앞뒤 점 보간 위치로 계산",
]


async def _day(d: datetime):
    """하루를 1시간씩 읽어 잇는다 — 하루 한 번에 읽으면 서버 문장 제한(20초)에 걸린다"""
    tracks, kinds = {}, {}
    for h in range(24):
        a = d + timedelta(hours=h)
        try:
            tr, kd = await db.fetch_tracks_typed(VTS_BOX, a, a + timedelta(hours=1))
        except db.OutOfHistory:
            continue
        for m, pts in tr.items():
            tracks.setdefault(m, []).extend(pts)
        kinds.update(kd)
    if not tracks:
        print(d.date(), "건너뜀: 기록 없음", flush=True)
        return None
    return tracks, kinds


def _plot(rows, chosen, budget, path):
    try:
        import matplotlib

        matplotlib.use("Agg")
        import matplotlib.pyplot as plt
    except ImportError:
        print("matplotlib 없음 — 그림 생략 (uv run --with matplotlib 로 실행)")
        return
    fig, ax = plt.subplots(figsize=(6, 4))
    for tc in TCPAS:
        rs = sorted((r for r in rows if r["rule"]["tcpa_max"] == tc), key=lambda r: r["alarms_per_hour"])
        ax.plot([r["alarms_per_hour"] for r in rs], [1 - r["recall"] for r in rs], marker="o", label=f"TCPA ≤ {tc:g}분")
    ax.axvline(budget, ls="--", c="gray")
    if chosen:
        ax.plot(chosen["alarms_per_hour"], 1 - chosen["recall"], "k*", ms=14)
    ax.set_xlabel("alarms / hour"), ax.set_ylabel("missed (lead ≥ 5 min)"), ax.legend(fontsize=7)
    fig.tight_layout(), fig.savefig(path, dpi=130)


async def main(a):
    lo, hi = await db.history_bounds()
    start = (
        datetime.fromisoformat(a.start).replace(tzinfo=UTC)
        if a.start
        else lo.replace(hour=0, minute=0, second=0, microsecond=0)
    )
    end = datetime.fromisoformat(a.end).replace(tzinfo=UTC) if a.end else hi
    rules = [Rule(k, tc) for k, tc in product(KS, TCPAS)]
    alarms = {r: [] for r in rules}
    truth, normal, cells, kinds_all, frames_n, n_basin = [], [], set(), {}, 0, 0
    days, d = [], start
    while d < end:
        days.append(d)
        d += timedelta(days=1)
    for d in days:  # 1차: 정박지(하루별 군집의 합)
        got = await _day(d)
        if got:
            cells |= await asyncio.to_thread(anc.anchorages, got[0])
    anc.save(cells, Path(a.out).parent / "anchorages.json")
    for d in days:  # 2차: 정답·경보
        t_day = time.time()
        got = await _day(d)
        if not got:
            continue
        tracks, kinds = got
        kinds_all.update(kinds)
        t0 = d.timestamp()

        def work(tracks=tracks, kinds=kinds, t0=t0):  # 이번 날 값을 묶어 스레드로 넘긴다
            fr = list(frames(tracks, kinds, t0, t0 + 86400 - 30))  # 정답: 보간 위치
            fa = frames(tracks, kinds, t0, t0 + 86400 - 30, interp=False)  # 경보: 그 시각까지 받은 마지막 보고만
            out = {r: [] for r in rules}
            for t, vs in fa:
                if len(vs) < 2:
                    continue
                ps = pairs_at(vs)
                for r in rules:
                    out[r].extend(tag(t, apply_rule(ps, r)))
            n = sum(len(vs) >= 2 for _, vs in fr)
            return close_approaches(iter(fr)), out, n

        evs, out, n = await asyncio.to_thread(work)
        frames_n += n
        basin = [e for e in evs if in_basin(e["lat"], e["lon"])]
        r_, n_ = split_normal([e for e in evs if not in_basin(e["lat"], e["lon"])], kinds, cells)
        n_basin += len(basin)
        truth += r_
        normal += n_
        for r in rules:
            alarms[r] += out[r]
        print(
            d.date(),
            f"배 {len(tracks)} · 정답 {len(r_)} · 북항안 {len(basin)} · 정상작업 {len(n_)} · 기본규칙 경보 {len(out[Rule()])} · {time.time() - t_day:.0f}s",
            flush=True,
        )
    hours = frames_n * 30 / 3600
    eps = {r: [e for e in episodes(al) if not in_basin(*pair_mid(e["first"]))] for r, al in alarms.items()}
    rows = sweep(eps, truth, normal, hours)
    chosen = pick(rows, a.budget)
    base = score(eps[Rule()], truth, normal, hours)
    best_rule = Rule(**chosen["rule"]) if chosen else Rule()
    res = {
        "dataset": f"부산 관제 해역 AIS 이력 {start:%Y-%m-%d}~{end:%Y-%m-%d}, 기록 있는 시간 {hours:.0f}h",
        "truth_def": "두 배 모두 2노트 이상·실제 거리 0.3해리 미만(같은 쌍 10분 안 재근접은 한 사건). 예인선·정박지 근접은 정상 작업으로 따로",
        "catch_def": "같은 쌍 첫 경보가 최근접 30분 전~5분 전(recall_10 은 10분 전)",
        "approx_notes": NOTES,
        "budget": a.budget,
        "hours": hours,
        "box": VTS_BOX,
        "inner_basin": INNER_BASIN,
        "n_basin_events": n_basin,
        "current_rule": {"rule": {"k": 1.0, "tcpa_max": 20.0}, **base},
        "pick": chosen,
        "pick_score": score(eps[best_rule], truth, normal, hours) if chosen else None,
        "rows": rows,
        "truth": truth,
        "normal": normal,
        "kinds": kinds_all,
        "pick_episodes": [
            {k: e[k] for k in ("pair", "t_first", "t_last", "severity", "n", "first")} for e in eps[best_rule]
        ],
    }
    Path(a.out).parent.mkdir(parents=True, exist_ok=True)
    Path(a.out).write_text(json.dumps(res, ensure_ascii=False, default=str))
    _plot(rows, chosen, a.budget, Path(a.out).parent / "curve.png")
    print(json.dumps({k: res[k] for k in ("dataset", "pick")}, ensure_ascii=False))
    print("지금 규칙:", {k: base[k] for k in ("n_truth", "recall", "recall_10", "alarms_per_hour", "n_normal")})


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--start"), ap.add_argument("--end")
    ap.add_argument("--budget", type=float, default=30.0)
    ap.add_argument("--out", default="var/vts/backtest.json")
    asyncio.run(main(ap.parse_args()))
