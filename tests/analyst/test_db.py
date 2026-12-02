"""읽기 전용 이력 조회 — backend/analyst/db.py"""
import os
from datetime import datetime, timedelta, timezone

import pytest

from backend.analyst import db

T0 = datetime(2026, 6, 16, tzinfo=timezone.utc)   # 기록이 촘촘한 날(6월 10–12·14–19일만 있음)
BUSAN = (34.95, 128.95, 35.15, 129.25)   # 남·서·북·동 ≈ 22 × 27 km


def test_range_limits():
    db.check_range(BUSAN, T0, T0 + timedelta(days=7))
    with pytest.raises(db.RangeError, match="범위를 줄이세요"):
        db.check_range((34.0, 128.0, 35.0, 129.2), T0, T0 + timedelta(hours=1))      # 한 변 111 km
    with pytest.raises(db.RangeError, match="범위를 줄이세요"):
        db.check_range(BUSAN, T0, T0 + timedelta(days=7, minutes=1))
    with pytest.raises(db.RangeError):
        db.check_range(BUSAN, T0, T0)                                                   # 빈 기간


@pytest.mark.asyncio
async def test_pool_is_read_only_and_bounded(monkeypatch):
    seen = {}

    async def fake_create_pool(**kw):
        seen.update(kw)
        return object()

    monkeypatch.setattr(db, "_pool", None)
    monkeypatch.setattr(db.asyncpg, "create_pool", fake_create_pool)
    await db.ensure_pool()
    s = seen["server_settings"]
    assert s["default_transaction_read_only"] == "on" and s["statement_timeout"] == "20000" and seen["max_size"] == 2


@pytest.mark.asyncio
async def test_db_down_raises_history_unavailable(monkeypatch):
    async def boom(**kw):
        raise OSError("connection refused")

    monkeypatch.setattr(db, "_pool", None)
    monkeypatch.setattr(db.asyncpg, "create_pool", boom)
    with pytest.raises(db.HistoryUnavailable):
        await db.fetch_tracks(BUSAN, T0, T0 + timedelta(hours=1))


@pytest.mark.asyncio
async def test_out_of_history_is_not_empty(monkeypatch):
    async def bounds():
        return datetime(2026, 5, 7, tzinfo=timezone.utc), datetime(2026, 11, 17, tzinfo=timezone.utc)

    monkeypatch.setattr(db, "history_bounds", bounds)
    with pytest.raises(db.OutOfHistory, match="이력 범위 밖"):
        await db.fetch_tracks(BUSAN, datetime(2026, 4, 1, tzinfo=timezone.utc), datetime(2026, 4, 2, tzinfo=timezone.utc))


@pytest.mark.skipif(not os.getenv("ANALYST_DB_IT"), reason="실DB(읽기 전용) — ANALYST_DB_IT=1")
@pytest.mark.asyncio
async def test_fetch_tracks_busan_one_hour():
    db._pool = None
    tr = await db.fetch_tracks(BUSAN, T0, T0 + timedelta(hours=1))
    assert tr and all(isinstance(k, str) for k in tr)
    t, lat, lon, kn = next(iter(tr.values()))[0]
    assert BUSAN[0] <= lat <= BUSAN[2] and BUSAN[1] <= lon <= BUSAN[3] and 0 <= kn < 60
    lo, hi = await db.history_bounds()
    assert lo < T0 < hi


@pytest.mark.asyncio
async def test_empty_period_inside_bounds_is_reported_as_no_records(monkeypatch):
    # 이력은 05-07~11-17 이지만 실제 기록은 6월 며칠뿐 — 빈 결과를 '사건 없음'으로 오해하면 안 된다
    async def bounds():
        return datetime(2026, 5, 7, tzinfo=timezone.utc), datetime(2026, 11, 17, tzinfo=timezone.utc)

    async def fetch(sql, *args):
        return []

    monkeypatch.setattr(db, "history_bounds", bounds)
    monkeypatch.setattr(db, "_fetch", fetch)
    with pytest.raises(db.OutOfHistory, match="기록이 없습니다"):
        await db.fetch_tracks(BUSAN, T0, T0 + timedelta(hours=1))
    with pytest.raises(db.OutOfHistory, match="기록이 없습니다"):
        await db.fetch_track("440123456", T0, T0 + timedelta(hours=1))


def test_rows_become_float_points():
    # PostgreSQL 14+ 의 extract(epoch …) 는 numeric(Decimal) — 분석 함수의 나눗셈·int() 에서 죽었다(실DB 스모크에서 발견)
    from decimal import Decimal
    [(t, lat, lon, kn)] = db._group([{"object_id": "1", "t": Decimal("1781568000.5"), "lat": 35.0, "lon": 129.0, "v": Decimal("3.2")}])["1"]
    assert all(type(x) is float for x in (t, lat, lon, kn))
