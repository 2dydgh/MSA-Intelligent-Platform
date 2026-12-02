"""다크쉽 과거 재생 — DB(trajectories, 읽기 전용)의 실제 AIS 끊김 사건을 가상 시각으로 다시 흘려 다크쉽 목록·알람·UniTower 연결을 시험한다.

실시간 피드는 정상 운항하는 배라 30분 넘는 끊김이 드물다(2026-11-16). 재생 사건은 의도적 끔과 수신 범위 이탈이 섞인 'AIS 공백 사건'이다.
사건: 한국 두 해역(부산·인천 앞), 화물선·유조선·군함, 끊김 30분–6시간, 끊기기 전후 모두 2노트 넘게 항해, 2 km 넘게 이동.
재생: 사건이 가장 많은 날의 첫 사건이 30분을 막 넘기기 직전부터 SPEED 배속(하루 16건쯤 — 30배속이면 몇 분마다 하나). 2분 넘게 아무도 안 부르면 다음 요청 때 처음부터.
"""
import logging
import time

from . import ais_stream

logger = logging.getLogger(__name__)
SPEED = 30
IDLE_RESET_S = 120
BOXES = ((34.8, 128.7, 35.3, 129.4), (36.8, 126.0, 37.6, 126.9))   # 부산 · 인천·평택 (남, 서, 북, 동)
_events: list[dict] | None = None
_state = {"t0": None, "start": None, "last": 0.0}

_SQL = """
WITH p AS (
  SELECT object_id, ship_type, record_time t, ST_Y(geom) lat, ST_X(geom) lon, velocity v, heading h,
         LAG(record_time) OVER w pt, LAG(ST_Y(geom)) OVER w plat, LAG(ST_X(geom)) OVER w plon,
         LAG(velocity) OVER w pv, LAG(heading) OVER w ph
  FROM trajectories
  WHERE object_type = 'ship' AND ship_type IN ('cargo', 'tanker', 'military_vessel')
    AND ({boxes})
  WINDOW w AS (PARTITION BY object_id ORDER BY record_time)
)
SELECT object_id, ship_type, plat, plon, pv, ph, extract(epoch FROM pt) lost_at, extract(epoch FROM t) back_at
FROM p
WHERE t - pt BETWEEN interval '30 minutes' AND interval '6 hours' AND pv > 2 AND v > 2
  AND ST_DistanceSphere(ST_MakePoint(plon, plat), ST_MakePoint(lon, lat)) > 2000
ORDER BY pt
"""


def dark_at(events: list[dict], t: float) -> list[dict]:
    """가상 시각 t 에 30분 넘게 끊겼고 아직 다시 안 잡힌 배 — 실시간과 같은 dark_view"""
    out = []
    for e in events:
        el = t - e["lost_at"]
        if el >= ais_stream._DARK_ENTER_S and t < e["back_at"] and (v := ais_stream.dark_view(e, el)):
            out.append(v)
    return out


async def _load(pool) -> list[dict]:
    boxes = " OR ".join(f"(ST_Y(geom) BETWEEN {s} AND {n} AND ST_X(geom) BETWEEN {w} AND {e})" for s, w, n, e in BOXES)
    async with pool.acquire() as conn:
        rows = await conn.fetch(_SQL.format(boxes=boxes))
    with ais_stream._vessels_lock:   # 이름은 DB 에 없다 — 지금 받고 있는 배면 그 이름, 아니면 MMSI
        names = {m: v.get("name") for m, v in ais_stream._vessels.items() if v.get("name")}
    return [{"mmsi": int(r["object_id"]), "name": names.get(int(r["object_id"])) or f"MMSI {r['object_id']}",
             "vessel_type": r["ship_type"], "lat": r["plat"], "lng": r["plon"], "sog": float(r["pv"] or 0),
             "cog": float(r["ph"] or 0), "lost_at": float(r["lost_at"]), "back_at": float(r["back_at"])} for r in rows]


def _replay_start(events: list[dict]) -> float:
    """사건이 가장 많은 날, 그날 첫 사건이 다크(30분)가 되기 1분 전"""
    days: dict[int, int] = {}
    for e in events:
        d = int(e["lost_at"] // 86400)
        days[d] = days.get(d, 0) + 1
    day = max(days, key=days.get)
    first = min(e["lost_at"] for e in events if int(e["lost_at"] // 86400) == day)
    return first + ais_stream._DARK_ENTER_S - 60


async def replay(pool) -> dict:
    """지금 재생 시각의 다크쉽 목록 + 재생 정보"""
    global _events
    if _events is None:
        t = time.time()
        _events = await _load(pool)
        logger.info(f"dark replay: {len(_events)} gap events loaded in {time.time() - t:.1f}s")
    now = time.time()
    if _state["t0"] is None or now - _state["last"] > IDLE_RESET_S:
        _state["t0"], _state["start"] = (_replay_start(_events) if _events else now), now
    _state["last"] = now
    vt = _state["t0"] + (now - _state["start"]) * SPEED
    ships = dark_at(_events, vt)
    return {"dark_ships": ships, "total": len(ships), "replay": {"t": vt, "speed": SPEED, "events": len(_events)}}
