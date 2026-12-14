"""확인된 AIS 끊김 보고 → 수색 재현 사건(UniTower learn/eval_cases.py 가 가져감).
사건 값은 보고에 저장한 감지 사건(event)에서, 그게 없는 옛 보고는 지도 근거(focus 의 gap 항목)에서 복원한다."""

import re
from datetime import UTC, datetime, timedelta

FMT = "%Y-%m-%dT%H:%MZ"


def _from_focus(rep: dict) -> dict | None:
    """옛 보고(event 저장 전) — 포커스 끊김 항목, 그것도 없으면(포커스 생기기 전) AI 가 그린 끊김 중 보고 배(MMSI)의 항목"""
    acts = (rep.get("answer") or {}).get("actions") or []
    mmsi = str((rep.get("mmsi") or [""])[0])
    focus = [it for a in acts if a.get("rid") == "focus" for it in a.get("items") or []]
    mine = [
        it
        for a in acts
        if a.get("rid") != "focus"
        for it in a.get("items") or []
        if mmsi and it.get("label", "").startswith(mmsi + " ·")
    ]
    for it in focus + mine:
        m = re.search(r"· (\d+)분", it.get("label", ""))
        if it.get("type") == "gap" and m and rep.get("at"):
            gap = int(m.group(1))
            try:
                back = datetime.strptime(rep["at"], FMT).replace(tzinfo=UTC) + timedelta(minutes=gap)
            except ValueError:  # 시각 형식이 다르면 복원 포기 → '사건 좌표 없음'(목록 전체가 500 나지 않게)
                return None
            return {
                "lost_time": rep["at"],
                "back_time": back.strftime(FMT),
                "gap_min": gap,
                "lost_lat": it["from"][0],
                "lost_lon": it["from"][1],
                "back_lat": it["to"][0],
                "back_lon": it["to"][1],
                "implausible": bool(it.get("warn")),
            }
    return None


def case_from_report(rep: dict, mode: str) -> dict:
    ev = rep.get("event") or _from_focus(rep)
    keys = ("lost_time", "back_time", "lost_lat", "lost_lon", "back_lat", "back_lon", "gap_min")
    ok = bool(ev) and all(ev.get(k) is not None for k in keys)
    c = {
        "report_id": rep["id"],
        "mode": mode,
        "split": mode,
        "area": rep.get("area"),
        "mmsi": str((rep.get("mmsi") or [""])[0]),
        **{k: (ev or {}).get(k) for k in keys},
        "implausible": bool((ev or {}).get("implausible")),
        "pre_track": rep.get("pre_track") or [],
        "excluded": None if ok else "사건 좌표 없음",
    }
    return c


def slim(rep: dict) -> dict:
    """상태 폴링용 — 수색 재현 자취(trace)를 뺀 사본. 자취는 GET /watch/cases/{id}/search 로 장면 열 때만"""
    sr = rep.get("search")
    if not sr or not sr.get("methods"):
        return rep
    ms = {m: {k: v for k, v in x.items() if k != "trace"} for m, x in sr["methods"].items()}
    return {**rep, "search": {**sr, "methods": ms}}


def search_counts(reports: list[dict]) -> dict:
    """실시간 확인 끊김 중 수색 재현이 된 것(제외 빼고) — 방법별 발견 수 k / 사건 수 n. 화면이 Wilson 구간을 붙인다"""
    rs = [
        r
        for r in reports
        if r.get("kind") == "gap"
        and r.get("status") == "confirmed"
        and (r.get("search") or {}).get("methods")
        and not r["search"].get("excluded")
    ]
    out: dict = {}
    for r in rs:
        for m, x in r["search"]["methods"].items():
            c = out.setdefault(m, {"k": 0, "n": 0})
            c["n"] += 1
            c["k"] += bool(x.get("found"))
    return {"n": len(rs), "methods": out}
