"""도구 결과 → 지도 근거 그림 액션(draw_evidence). 3D 지도(static/js/evidence-map.js)가 rid 별로 그린다."""

TOP = 10


def _gap(e):
    return {"type": "gap", "from": [e["lost_lat"], e["lost_lon"]], "to": [e["back_lat"], e["back_lon"]],
            "label": f"{e['mmsi']} · {e['gap_min']}분", "warn": bool(e.get("implausible"))}


def _enc(e):
    return {"type": "point", "at": [e["lat"], e["lon"]], "label": f"{e['a']} ↔ {e['b']} · {e['hours']}h"}


def _loiter(e):
    return {"type": "point", "at": [e["lat"], e["lon"]], "label": f"{e['mmsi']} · {e['hours']}h"}


_EVENTS = {"find_ais_gaps": ("gap", _gap), "find_encounters": ("encounter", _enc), "find_loitering": ("loiter", _loiter)}


def draw_action(rid: str, tool: str, data: dict) -> dict | None:
    if tool in _EVENTS:
        kind, f = _EVENTS[tool]
        items = [f(e) for e in (data.get("events") or [])[:TOP]]
    elif tool == "track_history":
        kind, pts = "track", data.get("points") or []
        items = [{"type": "line", "points": [[p[1], p[2]] for p in pts], "label": str(data.get("mmsi"))}] if len(pts) >= 2 else []
    else:
        return None
    return {"action": "draw_evidence", "rid": rid, "kind": kind, "items": items} if items else None
