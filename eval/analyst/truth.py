"""평가용 고정 세계 — 시나리오 시각(2026-06-18 12:00 UTC), '실시간' 선박 스냅샷, 위성 궤도, 질문 변수·정답.

실시간 피드가 평가 때 없을 수 있고(서버 꺼짐) 매번 바뀌므로, 이력 DB 에서 06-17 21:00–22:00 UTC 의 배별 마지막 위치로
'지금 떠 있는 배'를 얼린다(정적 정보 — 선명·IMO·길이 — 는 이력에 없어 비어 있다). 위성은 캐시 파일 하나로 고정.
정답은 같은 Ctx 로 도구를 직접 불러 만든다 — 에이전트와 정답이 같은 세계를 본다. 결과 파일은 var/eval(커밋 안 함).
"""
import json
import re
from datetime import datetime, timezone
from pathlib import Path

from backend.analyst import db, identity
from backend.analyst.tools import Ctx, call
from backend.services import satellite_tracker

NOW = datetime(2026, 6, 18, 12, 0, tzinfo=timezone.utc)
VAR = Path("var/eval")
SNAP = VAR / "snapshot.json"
GP = VAR / "sat_gp_cache.json"
BOXES = {"busan": (34.80, 128.80, 35.30, 129.50), "incheon": (37.10, 126.10, 37.70, 126.80)}


async def build_snapshot() -> list[dict]:
    if SNAP.exists():
        return json.loads(SNAP.read_text())
    vessels = []
    for s, w, n, e in BOXES.values():
        rows = await db._fetch("""
            SELECT DISTINCT ON (object_id) object_id, ST_Y(geom) lat, ST_X(geom) lon, velocity v, heading h, ship_type
            FROM trajectories WHERE object_type = 'ship' AND geom && ST_MakeEnvelope($1, $2, $3, $4, 4326)
              AND record_time >= '2026-06-17 21:00+00' AND record_time < '2026-06-17 22:00+00'
            ORDER BY object_id, record_time DESC""", w, s, e, n)
        for r in rows:
            if not r["object_id"].isdigit():
                continue
            m = int(r["object_id"])
            vessels.append({"mmsi": m, "name": "UNKNOWN", "type": r["ship_type"] or "unknown", "lat": round(r["lat"], 5),
                            "lng": round(r["lon"], 5), "sog": round(float(r["v"] or 0), 1), "cog": round(float(r["h"] or 0), 1),
                            "heading": float(r["h"] or 0), "callsign": "", "destination": "UNKNOWN", "imo": 0,
                            "country": identity.mid_country(m) or "UNKNOWN", "length": 0, "beam": 0, "draught": 0})
    VAR.mkdir(parents=True, exist_ok=True)
    SNAP.write_text(json.dumps(vessels))
    return vessels


def satellites() -> list[dict]:
    return satellite_tracker._classify(json.loads(GP.read_text()))


def make_ctx(vessels, gps) -> Ctx:
    return Ctx(now=NOW, vessels=vessels, gps=gps)


def _pick(data, path: str):
    """'events[].mmsi' · 'total' · 'events[0].mmsi' 같은 간단한 경로"""
    cur = [data]
    for part in path.split("."):
        m = re.fullmatch(r"(\w+)(\[(\d*)\])?", part)
        key, br, idx = m.group(1), m.group(2), m.group(3)
        cur = [c.get(key) for c in cur if isinstance(c, dict)]
        if br is not None:
            cur = [x for c in cur for x in (c or [])] if idx == "" else [c[int(idx)] for c in cur if c and len(c) > int(idx)]
    return cur


async def resolve(spec: dict, vessels, gps, env: dict):
    """{"tool", "args", "path", "flat"?} → 값. args 안의 "$이름" 은 env(앞서 구한 변수)로 바꾼다"""
    args = json.loads(json.dumps(spec["args"]), object_hook=lambda d: {k: env.get(v[1:], v) if isinstance(v, str) and v.startswith("$")
                                                                       else v for k, v in d.items()})
    r = await call(make_ctx(vessels, gps), spec["tool"], args)
    if not r["ok"]:
        raise RuntimeError(f"정답 생성 실패 {spec['tool']}: {r['error']}")
    vals = _pick(r["data"], spec["path"])
    return vals if spec.get("list") else (vals[0] if vals else None)
