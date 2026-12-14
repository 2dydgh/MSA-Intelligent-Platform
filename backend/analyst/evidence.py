"""도구 결과 → 지도 근거 그림 액션(draw_evidence). 3D 지도(static/js/evidence-map.js)가 rid 별로 그린다."""

import math
import statistics
from datetime import UTC, datetime

TOP = 10


def _gap(e):
    return {
        "type": "gap",
        "from": [e["lost_lat"], e["lost_lon"]],
        "to": [e["back_lat"], e["back_lon"]],
        "label": f"{e['mmsi']} · {e['gap_min']}분",
        "warn": bool(e.get("implausible")),
    }


def _enc(e):
    return {"type": "point", "at": [e["lat"], e["lon"]], "label": f"{e['a']} ↔ {e['b']} · {e['hours']}h"}


def _loiter(e):
    return {"type": "point", "at": [e["lat"], e["lon"]], "label": f"{e['mmsi']} · {e['hours']}h"}


_EVENTS = {
    "find_ais_gaps": ("gap", _gap),
    "find_encounters": ("encounter", _enc),
    "find_loitering": ("loiter", _loiter),
}


PAD_MIN = 30  # 끊기기 직전·다시 잡힌 직후 이만큼만 그린다 — 긴 항적은 무엇을 볼지 흐린다


def _epoch(iso: str) -> float:
    return datetime.strptime(iso, "%Y-%m-%dT%H:%MZ").replace(tzinfo=UTC).timestamp()


def _bearing(la0, lo0, la1, lo1) -> float:
    y = math.sin(math.radians(lo1 - lo0)) * math.cos(math.radians(la1))
    x = math.cos(math.radians(la0)) * math.sin(math.radians(la1)) - math.sin(math.radians(la0)) * math.cos(
        math.radians(la1)
    ) * math.cos(math.radians(lo1 - lo0))
    return math.degrees(math.atan2(y, x)) % 360


def gap_context(ev: dict, pts: list) -> dict:
    """끊김 보고의 근거 — AI 문장과 별개로 코드가 계산한 사실 몇 줄 + 직전/직후 짧은 항적.
    pts: (epoch, lat, lon, 노트) 시간순. lost/back_time 은 분 단위로 잘려 있어 1분 여유를 둔다."""
    lost, back = _epoch(ev["lost_time"]), _epoch(ev["back_time"])
    pad = PAD_MIN * 60
    before = [p for p in pts if lost - pad <= p[0] < lost + 60]
    after = [p for p in pts if back <= p[0] <= back + 60 + pad]
    req = ev.get("required_kn")
    f = [
        f"{ev['gap_min']}분 끊긴 사이 {ev['dist_km']} km 이동"
        + (f" — 필요 속력 {req}노트" if req is not None else "")
        + (", 물리적으로 불가능" if ev.get("implausible") else ", 가능한 속력")
    ]
    if ev.get("witnessed") is True:
        f.append("끊긴 동안 10 km 안 다른 배는 계속 수신됨 — 그 자리 수신은 되고 있었음")
    elif ev.get("witnessed") is False:
        f.append("끊긴 동안 10 km 안 다른 배도 수신 안 됨 — 수신 공백일 수 있음")
    if len(before) >= 2:
        course = _bearing(before[0][1], before[0][2], before[-1][1], before[-1][2])
        went = _bearing(ev["lost_lat"], ev["lost_lon"], ev["back_lat"], ev["back_lon"])
        d = round(abs((went - course + 180) % 360 - 180))
        f.append(
            f"끊기기 직전 침로와 다시 나타난 방향이 {d}° 차이 — "
            + ("가던 길 그대로" if d <= 30 else "방향을 틀었음" if d <= 90 else "거의 반대쪽에서 나타남")
        )
        v = round(statistics.median(p[3] for p in before), 1)
        if req is not None and v >= 3 and req < v * 0.7:
            f.append(
                f"끊기기 직전 {v}노트였는데 끊긴 동안 직선 기준 평균 {req}노트 — 그 사이 느려지거나 멈췄거나 돌아갔음"
            )
        elif req is not None and v >= 1 and req > v * 1.3:
            f.append(f"끊기기 직전 {v}노트였는데 끊긴 동안 직선 기준 평균 {req}노트 — 직전보다 빨리 움직였음")
        elif req is not None:
            f.append(f"끊기기 직전 {v}노트, 끊긴 동안 직선 기준 평균 {req}노트 — 비슷한 속력")
    else:
        f.append("끊기기 직전 30분 항적 없음 — 진행 방향 비교 불가")
    return {
        "before": [[p[1], p[2]] for p in before],
        "after": [[p[1], p[2]] for p in after],
        "facts": f,
        "pre_track": [[float(x) for x in p] for p in before],
    }  # [t, lat, lon, 노트] — 수색 재현 판 만들 때(UniTower)


def focus_action(kind: str, ev: dict, ctx: dict | None = None) -> dict:
    """감시 보고 자체 사건 — AI 가 그린 근거엔 대상 배의 끊김이 빠질 수 있어 늘 맨 앞에.
    끊김이면 직전·직후 짧은 항적(ctx)을 함께 — '가던 길이었나'를 지도로 확인"""
    f = {"gap": _gap, "encounter": _enc, "loiter": _loiter}[kind]
    items = [f(ev)]
    for key, name in (("before", "직전"), ("after", "직후")):
        if ctx and len(ctx.get(key) or []) >= 2:
            items.append({"type": "line", "points": ctx[key], "label": f"{ev['mmsi']} · {name} {PAD_MIN}분"})
    return {"action": "draw_evidence", "rid": "focus", "kind": kind, "items": items}


def draw_action(rid: str, tool: str, data: dict) -> dict | None:
    if tool in _EVENTS:
        kind, f = _EVENTS[tool]
        items = [f(e) for e in (data.get("events") or [])[:TOP]]
    elif tool == "track_history":
        kind, pts = "track", data.get("points") or []
        items = (
            [{"type": "line", "points": [[p[1], p[2]] for p in pts], "label": str(data.get("mmsi"))}]
            if len(pts) >= 2
            else []
        )
    else:
        return None
    return {"action": "draw_evidence", "rid": rid, "kind": kind, "items": items} if items else None
