"""에이전트 효과 채점 — 6주 채점에서 고른 기준의 경보 에피소드 표본을, 그 시각으로 돌아가(재생) 운영 에이전트에 조사시킨다.
'정상 작업'으로 접힌 비율 → 펼친 카드/시간이 얼마나 줄었나, 그리고 실제 근접(정답)인데 접힌 것은 몇 개나(= 에이전트가 만든 놓침).

  nice -n 19 uv run python -m backend.vts.agent_eval --n 100        # 18시 이후만(회사 LLM 낮 시간 보호). --force 로만 넘긴다
  입력 var/vts/backtest.json(pick_episodes·truth) · 결과 var/vts/agent_eval.jsonl(이어 하기)·agent_eval.json
표본: 정답에 맞은 에피소드와 아닌 것을 따로 뽑아(맞은 것은 표본 절반까지 전부) 모집단 크기로 다시 무게를 준다.
"""

import argparse
import asyncio
import json
import math
import random
import sys
from datetime import UTC, datetime
from pathlib import Path

from .score import WINDOW_S
from .verdict import collision_question, parse_verdict

START_HOUR = 18


def is_hit(ep: dict, truth: list[dict]) -> bool:
    p = sorted(ep["pair"])
    return any(sorted(t["pair"]) == p and t["t_cpa"] - WINDOW_S <= ep["t_first"] <= t["t_cpa"] for t in truth)


def sample(eps: list[dict], truth: list[dict], n: int = 100, seed: int = 0) -> list[dict]:
    rng = random.Random(seed)
    hits = [e for e in eps if is_hit(e, truth)]
    non = [e for e in eps if not is_hit(e, truth)]
    h = rng.sample(hits, min(len(hits), n // 2))
    s = rng.sample(non, min(len(non), n - len(h)))
    return [{**e, "hit": True} for e in h] + [{**e, "hit": False} for e in s]


def _wilson(k: int, n: int, z: float = 1.96) -> tuple[float, float]:
    if n == 0:
        return 0.0, 1.0
    p = k / n
    d = 1 + z * z / n
    c, r = (p + z * z / (2 * n)) / d, z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return max(0.0, c - r), min(1.0, c + r)


def effect(rows: list[dict], n_hit: int, n_non: int, hours: float) -> dict:
    def keep(hit):
        rs = [r for r in rows if r["hit"] is hit]
        k = sum(r["verdict"] != "정상 작업" for r in rs)
        return (k / len(rs) if rs else 1.0), _wilson(k, len(rs)) if rs else (1.0, 1.0)

    (kh, (lh, hh)), (kn, (ln, hn)) = keep(True), keep(False)
    hit_rows = [r for r in rows if r["hit"]]
    filt = sum(r["verdict"] == "정상 작업" for r in hit_rows)
    return {
        "shown_per_hour_rule": (n_hit + n_non) / hours,
        "shown_per_hour_agent": {
            "est": (n_hit * kh + n_non * kn) / hours,
            "ci95": [(n_hit * lh + n_non * ln) / hours, (n_hit * hh + n_non * hn) / hours],
        },
        "truth_filtered": {
            "sample": filt,
            "of": len(hit_rows),
            "est_share": filt / len(hit_rows) if hit_rows else None,
        },
        "unknown_rate": sum(r["verdict"] == "모름" for r in rows) / len(rows) if rows else None,
        "failed": sum(r["verdict"] == "조사 실패" for r in rows),
        "n": len(rows),
    }


def main_guard(now: datetime, force: bool):
    if now.hour < START_HOUR and not force:
        sys.exit(f"{START_HOUR}시 이후에만 돌린다(회사 LLM 낮 시간 보호) — 지금 {now:%H:%M}. 꼭 필요하면 --force")


async def run(a):
    from backend.analyst import agent
    from backend.analyst.tools import Ctx

    bt = json.loads(Path(a.backtest).read_text())
    eps, truth = bt["pick_episodes"], bt["truth"]
    smp = sample(eps, truth, a.n, a.seed)
    out = Path(a.out)
    done = {}
    if out.exists():
        for line in out.read_text().splitlines():
            r = json.loads(line)
            done[(tuple(r["pair"]), r["t_first"])] = r
    with out.open("a") as f:  # noqa: ASYNC230 — 한 번 쓰는 CLI, 결과를 한 줄씩 바로 남긴다
        for i, ep in enumerate(smp):
            key = (tuple(ep["pair"]), ep["t_first"])
            if key in done:
                continue
            at = datetime.fromtimestamp(ep["t_first"], tz=UTC)
            try:  # 재생: 그 시각 이후 기록·실시간 도구(기상) 금지
                ans = await agent.run(collision_question(ep["first"]), [], {}, ctx=Ctx(now=at, replay=True))
                text, failed = ans.get("text", ""), bool(ans.get("failed"))
            except Exception as e:
                text, failed = f"조사 실패: {type(e).__name__}: {e}", True
            r = {
                "pair": list(ep["pair"]),
                "t_first": ep["t_first"],
                "hit": ep["hit"],
                "severity": ep["severity"],
                "verdict": "조사 실패" if failed else parse_verdict(text),
                "text": text[:2000],
            }
            done[key] = r
            f.write(json.dumps(r, ensure_ascii=False) + "\n")
            f.flush()
            print(f"{i + 1}/{len(smp)} {'정답' if r['hit'] else '    '} {r['verdict']}", flush=True)
    rows = [done[(tuple(e["pair"]), e["t_first"])] for e in smp if (tuple(e["pair"]), e["t_first"]) in done]
    n_hit = sum(is_hit(e, truth) for e in eps)
    res = {
        "dataset": bt["dataset"],
        "rule": bt["pick"]["rule"],
        "model": "운영 분석 에이전트(ANALYST_LLM_URL)",
        "sample": f"정답 맞힌 에피소드 {sum(r['hit'] for r in rows)} + 나머지 {sum(not r['hit'] for r in rows)} (seed {a.seed})",
        **effect(rows, n_hit, len(eps) - n_hit, bt["hours"]),
    }
    Path(a.out).with_suffix(".json").write_text(json.dumps(res, ensure_ascii=False, indent=1))
    print(json.dumps(res, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--n", type=int, default=100)
    ap.add_argument("--seed", type=int, default=0)
    ap.add_argument("--backtest", default="var/vts/backtest.json")
    ap.add_argument("--out", default="var/vts/agent_eval.jsonl")
    ap.add_argument("--force", action="store_true")
    args = ap.parse_args()
    main_guard(datetime.now(), args.force)  # noqa: DTZ005 — 18시 규칙은 이 기계의 현지 시각
    asyncio.run(run(args))
