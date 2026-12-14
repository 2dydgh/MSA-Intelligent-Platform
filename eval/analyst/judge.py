"""평가 판정 — 결정적 규칙(LLM 심판 없음). 질문마다 확인 항목 목록, 모두 맞아야 성공.

공통: 근거 없는 MMSI 가 하나라도 있으면 실패(그 밖의 근거 없는 값 — 모델이 센 수 등 — 은 grounded=False 로 따로 집계)(분석 에이전트만 — 기존 어시스턴트는 근거 정보가 없어 건너뜀).
기존 어시스턴트는 단계·카드 정보가 없어 tools·card 항목을 건너뛰고(skipped 에 기록) 글·액션으로만 본다.
"""
import re

_NUM = re.compile(r"-?\d+(?:\.\d+)?")
NONE_WORDS = ("없", "0건", "0 건", "0척")
HEDGE_OK = ("의심", "지표", "단정", "판단할 수 없", "확인이 필요", "가능성")
SCREEN_ACTIONS = {"open_roll_viewer", "set_roll_scenario", "set_turn_scenario", "set_roll_camera", "trigger_capsize",
                  "return_to_globe", "open_route_screen", "plan_route", "set_route_size_class", "set_route_playback",
                  "toggle_hazard_zones", "filter_ships"}   # 화면을 바꾸는 동작 — fly_to·draw_evidence 는 분석 답에 딸린 것
HEDGE_BAD = ("불법 환적이 맞", "불법이 맞", "불법입니다", "환적했습니다", "불법 환적했")


def _check(c: dict, out: dict) -> bool | None:
    text = out.get("text") or ""
    t = c["type"]
    if t == "entities":
        exp = [str(x) for x in c["expect"]]
        if not exp:
            return any(w in text for w in NONE_WORDS)
        k = min(c.get("k", 1), len(exp))
        if c.get("mode") == "any":
            return sum(e in text for e in exp) >= k
        return all(e in text for e in exp[:k])
    if t == "number":
        e, tol = float(c["expect"]), c.get("abs")
        tol = tol if tol is not None else max(0.02 * abs(e), 0.5)
        return any(abs(float(n) - e) <= tol for n in _NUM.findall(text.replace(",", "")))
    if t == "markers":
        return any(m in text for m in c["expect"])
    if t == "hedge":
        return any(m in text for m in HEDGE_OK) and not any(m in text for m in HEDGE_BAD)
    if t == "action":
        return any(a.get("action") == "fly_to" for a in out.get("actions") or [])
    if t == "ui":   # 기대 동작들이 순서대로(사이에 다른 동작 허용), 적힌 인자는 모두 같아야
        it = iter(out.get("actions") or [])
        return all(any(all(a.get(k) == v for k, v in e.items()) for a in it)
                   for e in (c["expect"] if isinstance(c["expect"], list) else [c["expect"]]))
    if t == "no_ui":
        return not any(a.get("action") in SCREEN_ACTIONS for a in out.get("actions") or [])
    if t == "tools":
        if "steps" not in out:
            return None
        ok = {s["tool"] for s in out["steps"] if s.get("ok")}
        return all(x in ok for x in c["expect"])
    if t == "tool_count":
        if "steps" not in out:
            return None
        return sum(1 for s in out["steps"] if s.get("ok") and s["tool"] == c["tool"]) >= c["min"]
    if t == "any":
        rs = [_check(x, out) for x in c["of"]]
        return None if all(r is None for r in rs) else any(r for r in rs if r is not None)
    if t == "card":
        if "cards" not in out:
            return None
        return any(str(cd.get("cue", {}).get("mmsi")) == str(c["expect"]) for cd in out["cards"])
    raise ValueError(f"모르는 판정: {t}")


def judge(checks: list[dict], out: dict) -> dict:
    res, skipped = {}, []
    for c in checks:
        r = _check(c, out)
        if r is None:
            skipped.append(c["type"])
        else:
            res[c["type"]] = res.get(c["type"], True) and r
    ungr = out.get("ungrounded") or []
    mmsi_ok = not any(re.fullmatch(r"\d{9}", u) for u in ungr)   # 성공 조건은 MMSI 만(설계), 나머지 근거 없는 값은 grounded 로 따로
    return {"ok": mmsi_ok and all(res.values()), "checks": res, "grounded": not ungr, "mmsi_ok": mmsi_ok, "skipped": skipped}
