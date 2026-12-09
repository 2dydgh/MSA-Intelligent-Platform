"""행동 분석 순수 함수 — backend/analyst/analytics.py (합성 항적, 경계값)"""
from backend.analyst.analytics import encounters, gaps, loitering, track_summary

D_LAT_PER_M = 1 / 111_320


def line(t0, minutes, lat, lon, kn=1.0, step_s=60, dlat_m=0.0):
    """t0 부터 minutes 분 동안 1분 간격 점, 매 점 북쪽으로 dlat_m 씩"""
    return [(t0 + i * step_s, lat + i * dlat_m * D_LAT_PER_M, lon, kn) for i in range(int(minutes * 60 / step_s) + 1)]


SEA = (35.0, 129.3)          # 항구에서 먼 바다
PORTS = [(35.10, 129.04)]    # 부산항 근처 한 점


def test_gap_threshold():
    a = [(0, 35, 129, 10), (29 * 60, 35, 129.01, 10)]
    b = [(0, 35, 129, 10), (31 * 60, 35, 129.01, 10)]
    assert gaps({"A": a}) == [] and len(gaps({"B": b})) == 1


def test_gap_marks_implausible_jump():
    [g] = gaps({"A": [(0, 35.0, 129.0, 10), (1800, 35.54, 129.0, 10)]})     # 30분 동안 60 km = 32.4 해리 → 64.8 노트
    assert g["mmsi"] == "A" and g["gap_min"] == 30 and 60 < g["required_kn"] < 70 and g["implausible"]
    [ok] = gaps({"A": [(0, 35.0, 129.0, 10), (3600, 35.15, 129.0, 10)]})    # 1시간 16.7 km = 9 노트
    assert not ok["implausible"]


def _pair(minutes, sep_m=400, kn=1.5, t0=0):
    lat, lon = SEA
    return line(t0, minutes, lat, lon, kn), line(t0, minutes, lat + sep_m * D_LAT_PER_M, lon, kn)


def test_encounter_needs_two_hours_close_and_slow():
    a, b = _pair(119)
    assert encounters({"A": a, "B": b}, PORTS) == []
    a, b = _pair(121)
    [e] = encounters({"A": a, "B": b}, PORTS)
    assert {e["a"], e["b"]} == {"A", "B"} and e["hours"] >= 2 and 350 < e["median_dist_m"] < 450
    a, b = _pair(150, sep_m=700)
    assert encounters({"A": a, "B": b}, PORTS) == []          # 500 m 밖
    a, b = _pair(150, kn=3)
    assert encounters({"A": a, "B": b}, PORTS) == []          # 2 노트 이상


def test_encounter_excluded_near_port():
    lat, lon = PORTS[0][0] + 0.03, PORTS[0][1]                # 항구 3.3 km
    a, b = line(0, 150, lat, lon), line(0, 150, lat + 300 * D_LAT_PER_M, lon)
    assert encounters({"A": a, "B": b}, PORTS) == []


def test_encounters_same_pair_within_4h_merged():
    a1, b1 = _pair(130)
    a2, b2 = _pair(130, t0=130 * 60 + 3600)                   # 1시간 떨어져 다시
    [e] = encounters({"A": a1 + a2, "B": b1 + b2}, PORTS)
    assert e["hours"] > 5


def test_loitering_single_vessel():
    lat, lon = SEA
    slow = line(0, 180, lat, lon, kn=1.0)
    fast = line(181 * 60, 30, lat, lon, kn=8.0, dlat_m=250)
    [l] = loitering({"A": slow + fast}, PORTS)
    assert l["mmsi"] == "A" and 2.9 < l["hours"] <= 3.0
    assert loitering({"A": line(0, 100, lat, lon)}, PORTS) == []   # 1시간 40분


def test_track_summary_downsamples_to_200():
    pts = line(0, 600, 35.0, 129.0, kn=10, dlat_m=300)           # 601 점, 10시간
    s = track_summary(pts)
    assert s["n"] == 601 and len(s["points"]) <= 200 and s["points"][-1] == pts[-1]
    assert s["median_interval_s"] == 60 and s["max_kn"] == 10 and 175 < s["dist_km"] < 185 and s["gaps"] == 0


def test_gap_during_feed_outage_is_not_a_dark_event():
    # 수집이 통째로 끊긴 시간(해역의 어떤 배도 기록 없음)에 걸친 끊김은 그 배가 AIS 를 끈 게 아니다(실DB: 06-13 하루 비어 2,414건이 부풀었다)
    from backend.analyst.analytics import feed_outages
    busy = {f"S{i}": line(0, 600, 35.0 + i * 0.01, 129.0, kn=5, step_s=120) for i in range(5)}
    for k in busy:   # 200–300분 사이 모두 비움(수집 중단)
        busy[k] = [p for p in busy[k] if not 200 * 60 < p[0] < 300 * 60]
    dark = [(0, 35.5, 129.5, 8), (310 * 60, 35.6, 129.5, 8)]                   # 수집 중단에 걸친 끊김
    real = [(320 * 60, 35.5, 129.6, 8), (400 * 60, 35.6, 129.6, 8)]            # 수집이 살아 있을 때의 끊김
    tracks = {**busy, "X": dark, "Y": real}
    out = feed_outages(tracks)
    assert len(out) == 1 and out[0][0] <= 210 * 60 and out[0][1] >= 290 * 60   # 10분 칸 정밀도
    assert [g["mmsi"] for g in gaps(tracks, outages=out)] == ["Y"]


def test_sparse_area_silence_is_not_an_outage():
    # 배가 몇 척 없는 해역에선 '아무도 기록 없음'이 수집 중단이 아니라 그냥 한산한 것 — 끊김을 지우면 안 된다
    from backend.analyst.analytics import feed_outages
    one = {"A": [(0, 35.0, 129.0, 10), (3600, 35.5, 129.0, 10)]}
    assert feed_outages(one) == [] and len(gaps(one, outages=feed_outages(one))) == 1


def test_partial_outage_where_few_ships_still_report_is_an_outage():
    # 표본 검토에서 발견: 06-17 은 수집 중단 시간에도 몇 척은 기록돼 '아무도 없음' 조건이 안 걸렸다 → 그 시간에 걸친 긴 끊김이 다크로 잡힘
    from backend.analyst.analytics import feed_outages
    busy = {f"S{i}": line(0, 600, 35.0 + i * 0.001, 129.0, kn=5, step_s=120) for i in range(50)}
    for i, k in enumerate(busy):
        if i >= 2:   # 200–300분에는 50척 중 2척만 기록
            busy[k] = [p for p in busy[k] if not 200 * 60 < p[0] < 300 * 60]
    x = [(0, 35.5, 129.5, 8), (310 * 60, 35.6, 129.5, 8)]
    out = feed_outages({**busy, "X": x})
    assert len(out) == 1 and out[0][0] <= 210 * 60 and out[0][1] >= 290 * 60
    assert [g["mmsi"] for g in gaps({**busy, "X": x}, outages=out) if g["mmsi"] == "X"] == []


def test_gap_without_movement_is_not_a_dark_event():
    # 표본 검토: 끊김 83% 가 항구에 서 있던 배(끊기기 전·후 같은 자리) — 신호 공백일 뿐 '끄고 다녀온' 게 아님
    still = [(0, 35.1, 129.04, 0), (72 * 60, 35.1, 129.0401, 0)]           # 72분, 약 9 m
    assert gaps({"S": still}) == []
    assert len(gaps({"S": still}, min_move_km=0)) == 1


def test_witness_present_and_absent():
    from backend.analyst.analytics import witnessed
    g = {"mmsi": "1", "lost_t": 0, "back_t": 3600, "lost_lat": 35.0, "lost_lon": 129.0}
    assert witnessed(g, {"2": [(1800, 35.02, 129.0, 5)]})            # 2.2 km, 끊긴 사이
    assert not witnessed(g, {"2": [(1800, 35.3, 129.0, 5)]})         # 33 km
    assert not witnessed(g, {"2": [(4000, 35.0, 129.0, 5)]})         # 다시 잡힌 뒤
    assert not witnessed(g, {"1": [(1800, 35.0, 129.0, 5)]})         # 자기 자신은 증인 아님


def test_padded_area_never_exceeds_limit():
    from datetime import datetime, timedelta, timezone

    from backend.analyst import db, places
    from backend.analyst.analytics import pad_area
    t0 = datetime(2026, 12, 9, tzinfo=timezone.utc)
    for lat, r in [(24.5, 50), (34.5, 50), (35.05, 20), (1.22, 30)]:
        a0 = places.area_around(lat, 120.0, r)
        a = pad_area(a0, 10, db.MAX_SIDE_KM)
        db.check_range(a, t0, t0 + timedelta(hours=6))   # RangeError 없음
        assert a[0] <= a0[0] and a[2] >= a0[2]
    small = places.area_around(35.05, 129.1, 20)
    assert pad_area(small, 10, 100)[0] < small[0] - 0.08          # 넉넉한 해역은 10 km(≈0.09°) 다 넓힘
