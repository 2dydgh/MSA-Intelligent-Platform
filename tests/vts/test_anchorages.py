"""정박지 군집 (backend/vts/anchorages.py)"""

from backend.vts.anchorages import anchorages, in_anchorage, load, save


def _stay(lat, lon, hours, kn=0.2, t0=0):
    return [(t0 + i * 600, lat + i * 1e-5, lon, kn) for i in range(int(hours * 6) + 1)]


def test_five_slow_ships_make_an_anchorage(tmp_path):
    tr = {str(m): _stay(35.0, 129.0, 3) for m in range(5)}
    cells = anchorages(tr)
    assert len(cells) == 1 and in_anchorage(cells, 35.0005, 129.0005) and not in_anchorage(cells, 35.1, 129.0)
    save(cells, tmp_path / "a.json")
    assert load(tmp_path / "a.json") == cells


def test_four_ships_or_short_stays_dont():
    assert anchorages({str(m): _stay(35.0, 129.0, 3) for m in range(4)}) == set()
    assert anchorages({str(m): _stay(35.0, 129.0, 1) for m in range(5)}) == set()
    assert anchorages({str(m): _stay(35.0, 129.0, 3, kn=3.0) for m in range(5)}) == set()
