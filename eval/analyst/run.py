"""분석 에이전트 평가 실행기.

  python -m eval.analyst.run --config 27b --repeat 3     # 실행(이어 하기: 이미 한 (질문, 회차)는 건너뜀)
  python -m eval.analyst.run --report                    # 표(전체 · 기존 어시스턴트도 답할 수 있는 질문만)

설정: 27b = 새 에이전트 + 사내 Qwen3.6-27B · 9b = 새 에이전트 + Ollama qwen3.5:9b · legacy = 기존 어시스턴트(Ollama 9B).
결과는 var/eval/<설정>.jsonl(개별 MMSI 포함 — 커밋 안 함). 서버를 거치지 않고 모듈을 직접 부른다.
"""
import argparse
import asyncio
import json
import statistics
import time

from backend.analyst import agent
from backend.services import ais_stream, llm_agent

from . import truth
from .judge import judge

QFILE = "eval/analyst/questions.json"
CONFIGS = {
    "27b": dict(url=agent.LLM_URL, model=agent.LLM_MODEL, extra=None),
    "9b": dict(url="http://localhost:11434/v1", model="qwen3.5:9b", extra={"reasoning_effort": "none"}),
}


async def prepare():
    spec = json.loads(open(QFILE).read())
    vessels, gps = await truth.build_snapshot(), truth.satellites()
    cache = truth.VAR / "truth.json"
    if cache.exists():
        return spec, vessels, gps, _fill_missing(spec, json.loads(cache.read_text()))
    env = {}
    for name, v in spec["vars"].items():
        val = await truth.resolve(v, vessels, gps, env)
        env[name] = int(val) if isinstance(val, str) and val.isdigit() else val   # 이력의 MMSI 는 문자열, 도구 인자는 정수
    expected = {}
    for q in spec["questions"]:
        exp = []
        for c in q["checks"]:
            e = c.get("expect")
            if isinstance(e, dict) and c["type"] != "ui":   # ui 기대값은 글자 그대로
                e = await truth.resolve(e, vessels, gps, env)
                if isinstance(e, list):
                    e = list(dict.fromkeys(str(x) for x in e))   # 같은 배 여러 사건 → 처음 나온 순서대로 한 번
            elif isinstance(e, list):
                e = [env.get(x[1:], x) if isinstance(x, str) and x.startswith("$") else x for x in e]
            exp.append(e)
        expected[q["id"]] = {"q": q["q"].format(**env), "expect": exp}
    cache.write_text(json.dumps(expected, ensure_ascii=False))
    return spec, vessels, gps, expected


async def ask(config: str, q: str, vessels, gps, context: dict | None = None) -> dict:
    t0 = time.monotonic()
    if config == "legacy":
        ais_stream.get_ais_vessels = lambda: vessels   # 기존 어시스턴트도 같은 '지금'을 보게
        r = await llm_agent.chat(q, [], context or {})
        return {"text": r.get("text", ""), "actions": r.get("actions", []), "stats": {"ms": round((time.monotonic() - t0) * 1000)}}
    c = CONFIGS[config]
    llm = agent.OpenAIChat(c["url"], c["model"], c["extra"])
    return await agent.run(q, [], context or {}, ctx=truth.make_ctx(vessels, gps), llm=llm)


async def run(config: str, repeat: int, only: set[str] | None):
    spec, vessels, gps, expected = await prepare()
    out = truth.VAR / f"{config}.jsonl"
    done = set()
    if out.exists():
        done = {(r["id"], r["rep"]) for r in map(json.loads, out.read_text().splitlines())}
    for rep in range(repeat):
        for q in spec["questions"]:
            if (q["id"], rep) in done or (only and q["id"] not in only):
                continue
            e = expected[q["id"]]
            checks = _checks(q, e["expect"])
            try:
                r = await ask(config, e["q"], vessels, gps, q.get("context"))
            except Exception as ex:   # 한 질문의 실패가 평가 전체를 멈추지 않게
                r = {"text": f"(실행 오류 {type(ex).__name__}: {ex})", "error": True, "stats": {}}
            j = judge(checks, r)
            row = {"id": q["id"], "cat": q["cat"], "common": q.get("common", False), "rep": rep, "config": config, **j,
                   "text": r.get("text", "")[:3000], "steps": r.get("steps"), "ungrounded": r.get("ungrounded"),
                   "stats": r.get("stats"), "cards": r.get("cards"), "actions": r.get("actions"), "error": r.get("error", False)}
            with out.open("a") as f:
                f.write(json.dumps(row, ensure_ascii=False) + "\n")
            print(config, rep, q["id"], "OK " if j["ok"] else "FAIL", j["checks"], r.get("stats", {}).get("ms"), flush=True)


def _fill_missing(spec: dict, expected: dict) -> dict:
    """캐시 뒤에 더한 문항 — 기대값이 모두 글자 그대로면 그대로 받는다(도구로 정답을 만드는 문항은 캐시를 지우고 다시)"""
    for q in spec["questions"]:
        if q["id"] in expected:
            continue
        if "{" in q["q"] or any(isinstance(c.get("expect"), dict) and c["type"] != "ui" for c in q["checks"]):
            raise ValueError(f"{q['id']}: 도구로 정답을 만드는 새 문항 — var/eval/truth.json 을 지우고 다시")
        expected[q["id"]] = {"q": q["q"], "expect": [c.get("expect") for c in q["checks"]]}
    return expected


def _checks(q: dict, cached: list) -> list[dict]:
    """도구로 만든 정답·변수는 캐시에서, 글자 그대로의 기대값(표현 목록 등)은 질문 파일에서 — 표현을 고치면 바로 반영"""
    out = []
    for c, x in zip(q["checks"], cached):
        e = c.get("expect")
        literal = c["type"] in ("ui", "no_ui") or e is not None and not isinstance(e, dict) and not (isinstance(e, list) and any(str(v).startswith("$") for v in e))
        out.append({**c, "expect": e if literal else x})
    return out


def rejudge(src: str, dst: str):
    """저장된 답을 지금 판정으로 다시 매긴다(에이전트를 다시 돌리지 않음) — 판정 변경의 효과를 따로 보이려고"""
    spec = json.loads(open(QFILE).read())
    expected = _fill_missing(spec, json.loads((truth.VAR / "truth.json").read_text()))
    qs = {q["id"]: q for q in spec["questions"]}
    rows = []
    for r in map(json.loads, open(src).read().splitlines()):
        q, e = qs[r["id"]], expected[r["id"]]
        checks = _checks(q, e["expect"])
        keys = ("text",) if r["config"] == "legacy" else ("text", "steps", "ungrounded", "cards")
        out = {k: r[k] for k in keys if r.get(k) is not None}
        # 예전 줄엔 actions 가 없다 — 그때의 action 판정을 그대로 쓴다
        out["actions"] = r.get("actions") or ([{"action": "fly_to"}] if r["checks"].get("action") else [])
        rows.append({**r, **judge(checks, out)})
    open(dst, "w").write("".join(json.dumps(x, ensure_ascii=False) + "\n" for x in rows))


def _pct(xs, p):
    xs = sorted(xs)
    return xs[min(len(xs) - 1, int(round(p * (len(xs) - 1))))] if xs else None


def report(d=None) -> str:
    d = d or truth.VAR
    rows = {c: [json.loads(x) for x in (d / f"{c}.jsonl").read_text().splitlines()]
            for c in ("27b", "9b", "legacy") if (d / f"{c}.jsonl").exists()}
    lines = ["| 설정 | 묶음 | 실행 | 성공률 | 근거 없는 MMSI / 근거 없는 값이 있는 답 | 잘못된 도구 호출(평균) | 도구 호출(평균) | 시간 중앙값 / 95% |",
             "|---|---|---|---|---|---|---|---|"]
    for c, rs in rows.items():
        for label, sub in (("전체", rs), ("공통", [r for r in rs if r["common"]])):
            if not sub:
                continue
            ok = sum(r["ok"] for r in sub) / len(sub)
            ungr = (f"{sum(not r['mmsi_ok'] for r in sub) / len(sub):.0%} / {sum(not r['grounded'] for r in sub) / len(sub):.0%}"
                    if c != "legacy" else "측정 안 됨")
            bad = statistics.mean(r["stats"].get("bad_calls", 0) for r in sub) if c != "legacy" else None
            calls = statistics.mean(r["stats"].get("tool_calls", 0) for r in sub) if c != "legacy" else None
            ms = [r["stats"].get("ms") for r in sub if r["stats"].get("ms")]
            lines.append(f"| {c} | {label} | {len(sub)} | {ok:.0%} | {ungr} | {'' if bad is None else f'{bad:.2f}'} | "
                         f"{'' if calls is None else f'{calls:.1f}'} | {statistics.median(ms) / 1000:.1f} s / {_pct(ms, 0.95) / 1000:.1f} s |")
    lines += ["", "| 갈래 | " + " | ".join(rows) + " |", "|---|" + "---|" * len(rows)]
    cats = list(dict.fromkeys(r["cat"] for rs in rows.values() for r in rs))
    for cat in cats:
        cells = []
        for rs in rows.values():
            sub = [r for r in rs if r["cat"] == cat]
            cells.append(f"{sum(r['ok'] for r in sub)}/{len(sub)}" if sub else "")
        lines.append(f"| {cat} | " + " | ".join(cells) + " |")
    return "\n".join(lines)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", choices=["27b", "9b", "legacy"])
    ap.add_argument("--repeat", type=int, default=3)
    ap.add_argument("--only", default="")
    ap.add_argument("--report", action="store_true")
    ap.add_argument("--dir", default="")
    ap.add_argument("--rejudge", nargs=2, metavar=("SRC", "DST"))
    a = ap.parse_args()
    if a.rejudge:
        rejudge(*a.rejudge)
    elif a.report:
        from pathlib import Path
        print(report(Path(a.dir) if a.dir else None))
    else:
        asyncio.run(run(a.config, a.repeat, set(filter(None, a.only.split(",")))))
