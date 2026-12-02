"""과거 AIS 끊김 사건 재생 — 가상 시각 T 에 '30분 넘게 끊겼고 아직 안 돌아온' 배만 다크쉽으로"""
from backend.services import dark_replay

EV = [  # lost_at·back_at 은 초. 마지막 위치 35.0N 129.0E, 동쪽 10노트
    {"mmsi": 1, "name": "A", "vessel_type": "cargo", "lat": 35.0, "lng": 129.0, "sog": 10.0, "cog": 90.0, "lost_at": 1000.0, "back_at": 1000.0 + 7200},
    {"mmsi": 2, "name": "B", "vessel_type": "tanker", "lat": 35.1, "lng": 129.1, "sog": 8.0, "cog": 0.0, "lost_at": 5000.0, "back_at": 5000.0 + 3000},
]


def test_only_ships_dark_for_30min_and_not_back_yet():
    assert [d["mmsi"] for d in dark_replay.dark_at(EV, 1000 + 1700)] == []          # 28분 — 아직 아님
    assert [d["mmsi"] for d in dark_replay.dark_at(EV, 1000 + 3600)] == [1]         # 1시간
    assert [d["mmsi"] for d in dark_replay.dark_at(EV, 5000 + 2400)] == [1, 2]      # 둘 다
    assert [d["mmsi"] for d in dark_replay.dark_at(EV, 5000 + 3100)] == [1]         # B 는 다시 잡힘


def test_replay_entry_uses_same_prediction_as_live():
    d = dark_replay.dark_at(EV, 1000 + 3600)[0]
    assert d["minutes_dark"] == 60 and (d["lat"], d["lng"]) == (35.0, 129.0)
    assert abs(d["pred_lng"] - (129.0 + 18520 / (111320 * 0.81915))) < 2e-3          # 18.5 km 동쪽
    assert abs(d["radius_nm"] - 12441 * (10 / 8.7) / 1852) < 0.2 and d["radius_max_nm"] == 24.0
