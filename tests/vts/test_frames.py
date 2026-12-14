"""항적 → 30초 프레임 (backend/vts/frames.py)"""
from backend.vts.frames import VTS_BOX, frames


def test_frame_interpolates_and_derives_cog():
    tr = {"1": [(0, 35.0, 129.0, 10.0), (60, 35.001, 129.0, 10.0), (120, 35.002, 129.0, 10.0)]}
    out = dict(frames(tr, {"1": "cargo"}, 60, 120, 30))
    v = out[90][0]
    assert abs(v["lat"] - 35.0015) < 1e-6 and v["sog"] == 10.0 and abs(v["cog"] - 0.0) < 1 and v["ais_class"] == "A"
    assert v["mmsi"] == "1" and v["type"] == "cargo" and v["lng"] == 129.0


def test_frame_uses_past_points_only():
    tr = {"1": [(0, 35.0, 129.0, 10.0), (60, 35.001, 129.0, 10.0), (120, 35.001, 129.001, 10.0)]}   # 60초 뒤 동쪽으로 꺾음
    v = dict(frames(tr, {}, 90, 90, 30))[90][0]
    assert abs(v["cog"] - 0.0) < 1          # 꺾인 미래(120초)를 보지 않음 — 직전 두 점(0→60)은 북쪽


def test_gap_over_6min_not_emitted():
    tr = {"1": [(0, 35.0, 129.0, 10.0), (400, 35.01, 129.0, 10.0)]}
    assert dict(frames(tr, {}, 200, 200, 30))[200] == []


def test_box_is_busan_approach():
    s, w, n, e = VTS_BOX
    assert s < 35.05 < n and w < 129.10 < e and w < 128.80   # 북항·신항 둘 다


def test_inner_basin_excluded_but_approach_kept():
    from backend.vts.frames import in_basin, pair_mid
    assert in_basin(35.09, 129.09)          # 하루 시험의 근접 몰린 곳(북항 안쪽)
    assert not in_basin(35.05, 129.10)      # 북항 바깥 접근 수로
    assert not in_basin(35.07, 128.80)      # 신항 쪽
    r = {"ship_a": {"lat": 35.09, "lng": 129.08}, "ship_b": {"lat": 35.09, "lng": 129.10}}
    assert pair_mid(r) == (35.09, 129.09)


def test_alarm_frames_use_last_reported_position_only():
    tr = {"1": [(0, 35.0, 129.0, 10.0), (60, 35.001, 129.0, 10.0), (120, 35.002, 129.0, 10.0)]}
    v = dict(frames(tr, {}, 90, 90, 30, interp=False))[90][0]
    assert v["lat"] == 35.001                        # 그 시각까지 받은 마지막 보고 — 다음 점(120초)을 보지 않음
    tr = {"1": [(0, 35.0, 129.0, 10.0), (60, 35.001, 129.0, 10.0), (500, 35.01, 129.0, 10.0)]}
    assert dict(frames(tr, {}, 90, 90, 30, interp=False))[90] != []      # 다음 점이 늦게 와도 지금은 모른다
    assert dict(frames(tr, {}, 450, 450, 30, interp=False))[450] == []   # 마지막 보고가 6분 넘게 지났으면 뺌
