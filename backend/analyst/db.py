"""AIS 이력(trajectories) 읽기 전용 조회 — 분석 전용 풀(최대 2 연결, 문장 20 s, 읽기 전용 트랜잭션).

실시간 history_writer 가 같은 DB 에 쓰므로 분석이 몰려도 쓰기를 굶기지 않게 연결 수를 묶고, 한 번에 볼 수 있는 범위를
해역 한 변 100 km · 기간 7 일로 제한한다. 칸: object_id(MMSI 문자열)·record_time·geom·velocity(노트)·heading·ship_type.
"""

import asyncio
from datetime import datetime, timedelta

import asyncpg

from backend import config

from .identity import haversine_km
from .types import Area, Point

MAX_SIDE_KM = 100
MAX_SPAN = timedelta(days=7)
MAX_ROWS = 600_000  # 해역 조회 한 번의 행 상한 — 넘으면 '범위를 줄이세요'(실시간 피드와 같은 프로세스 메모리 보호). 부산 20 km·4 일 ≈ 19만 행
QUERY_S = 25  # 연결 대기·풀 대기·문장 실행을 합친 상한(서버 statement_timeout 20 s 보다 조금 길게)
_pool = None
_pool_lock = asyncio.Lock()
_bounds: tuple[datetime, datetime] | None = None


class RangeError(ValueError):
    pass


class OutOfHistory(ValueError):
    pass


class HistoryUnavailable(RuntimeError):
    pass


def check_range(area: Area, start: datetime, end: datetime) -> None:
    s, w, n, e = area
    if not (s < n and w < e):
        raise RangeError("해역은 남<북, 서<동 이어야 합니다")
    ns, ew = haversine_km(s, w, n, w), haversine_km((s + n) / 2, w, (s + n) / 2, e)
    if max(ns, ew) > MAX_SIDE_KM:
        raise RangeError(f"범위를 줄이세요 — 해역 한 변 {max(ns, ew):.0f} km (최대 {MAX_SIDE_KM} km)")
    if end <= start:
        raise RangeError("기간의 끝이 시작보다 뒤여야 합니다")
    if end - start > MAX_SPAN:
        raise RangeError(f"범위를 줄이세요 — 기간 {(end - start).total_seconds() / 86400:.1f} 일 (최대 7 일)")


async def ensure_pool():
    global _pool
    async with _pool_lock:  # 동시에 처음 부르면 풀이 둘 생겨 연결 2 개 한도를 넘던 것
        if _pool is None:
            try:
                _pool = await asyncio.wait_for(
                    asyncpg.create_pool(
                        user=config.DB_USER,
                        password=config.DB_PASSWORD,
                        database=config.DB_NAME,
                        host=config.DB_HOST,
                        port=config.DB_PORT,
                        min_size=0,
                        max_size=2,
                        timeout=5,  # timeout = 연결 하나 맺는 상한
                        server_settings={"default_transaction_read_only": "on", "statement_timeout": "20000"},
                    ),
                    timeout=5,
                )
            except Exception as e:  # 연결 실패·시간 초과 — 실시간 기능은 계속, 이력 도구만 '사용 불가'
                raise HistoryUnavailable(f"이력 DB 사용 불가: {e}") from e
    return _pool


async def _fetch(sql: str, *args):
    pool = await ensure_pool()
    try:  # min_size=0 이라 실제 연결은 여기서 — 연결·풀 대기·실행 전체를 묶는다
        return await asyncio.wait_for(pool.fetch(sql, *args), timeout=QUERY_S)
    except (TimeoutError, asyncpg.PostgresError, OSError) as e:
        raise HistoryUnavailable(f"이력 DB 사용 불가: {type(e).__name__} {e}") from e


async def history_bounds() -> tuple[datetime, datetime]:
    global _bounds
    if _bounds is None:
        r = (
            await _fetch("SELECT min(record_time) lo, max(record_time) hi FROM trajectories WHERE object_type = 'ship'")
        )[0]
        _bounds = (r["lo"], r["hi"])
    return _bounds


async def _check_history(start: datetime, end: datetime):
    """시작 전만 거른다 — 최대 시각은 기록이 계속 쌓여 캐시가 낡으므로 위쪽은 _ensure_records 가 실제로 본다"""
    lo, _ = await history_bounds()
    if end < lo:
        raise OutOfHistory(f"이력 범위 밖 — 기록은 {lo:%Y-%m-%d %H:%M} UTC 부터")


async def _ensure_records(found: bool, start: datetime, end: datetime, area_scoped: bool = False):
    """결과가 비었으면 그 기간에 기록 자체가 있는지 본다 — 기록이 군데군데 비어 있다(6월 며칠에 몰림).
    해역 조회인데 기간엔 기록이 있으면 그 해역이 수신 범위 밖일 수 있다 — '사건 없음'과 다르다."""
    if found:
        return
    any_row = await _fetch(
        "SELECT 1 FROM trajectories WHERE record_time >= $1 AND record_time < $2 LIMIT 1", start, end
    )
    if not any_row:
        raise OutOfHistory(
            f"이 기간({start:%Y-%m-%d %H:%M}–{end:%Y-%m-%d %H:%M} UTC)에는 기록이 없습니다 — 기록이 빈 날이 많다"
        )
    if area_scoped:
        raise OutOfHistory(
            "이 해역·기간에 AIS 기록이 하나도 없습니다 — 수신 범위 밖일 수 있어 '사건 없음'으로 볼 수 없음"
        )


def _group(rows) -> dict[str, list[Point]]:
    out: dict[str, list[Point]] = {}
    for r in rows:
        out.setdefault(r["object_id"], []).append((float(r["t"]), float(r["lat"]), float(r["lon"]), float(r["v"] or 0)))
    return out


_SQL_AREA = """
SELECT object_id, extract(epoch FROM record_time) t, ST_Y(geom) lat, ST_X(geom) lon, velocity v, ship_type
FROM trajectories
WHERE object_type = 'ship' AND geom && ST_MakeEnvelope($1, $2, $3, $4, 4326)
  AND record_time >= $5 AND record_time < $6 {types}
ORDER BY object_id, record_time
LIMIT {limit}
"""


async def fetch_tracks_typed(
    area: Area, start: datetime, end: datetime, types: list[str] | None = None
) -> tuple[dict[str, list[Point]], dict[str, str]]:
    """(MMSI → 항적, MMSI → 선종)"""
    check_range(area, start, end)
    await _check_history(start, end)
    s, w, n, e = area
    args = [w, s, e, n, start, end]
    sql = _SQL_AREA.format(types="AND ship_type = ANY($7)" if types else "", limit=MAX_ROWS + 1)
    if types:
        args.append(types)
    rows = await _fetch(sql, *args)
    if len(rows) > MAX_ROWS:
        raise RangeError(f"범위를 줄이세요 — 기록이 {MAX_ROWS:,} 행을 넘음(해역이나 기간을 줄여 나눠 조회)")
    out, kinds = await asyncio.to_thread(lambda: (_group(rows), {r["object_id"]: r["ship_type"] for r in rows}))
    await _ensure_records(bool(out), start, end, area_scoped=True)
    return out, kinds


async def fetch_tracks(
    area: Area, start: datetime, end: datetime, types: list[str] | None = None
) -> dict[str, list[Point]]:
    return (await fetch_tracks_typed(area, start, end, types))[0]


async def fetch_track(mmsi: str, start: datetime, end: datetime) -> list[Point]:
    if end <= start or end - start > MAX_SPAN:
        raise RangeError("범위를 줄이세요 — 기간은 최대 7 일")
    await _check_history(start, end)
    rows = await _fetch(
        """SELECT object_id, extract(epoch FROM record_time) t, ST_Y(geom) lat, ST_X(geom) lon, velocity v
                           FROM trajectories WHERE object_id = $1 AND record_time >= $2 AND record_time < $3
                           ORDER BY record_time""",
        str(mmsi),
        start,
        end,
    )
    await _ensure_records(bool(rows), start, end)
    return (await asyncio.to_thread(_group, rows)).get(str(mmsi), [])
