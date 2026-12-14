"""Sentinel-2 L2A 영상 검색(기간 지정) — Microsoft Planetary Computer STAC(키 없음, 좌표만 보냄).
기존 sentinel_search.search_sentinel2_scene 은 최근 30 일 가장 맑은 장면 하나만 줘서, 기간을 받는 검색을 따로 둔다."""

from datetime import datetime

STAC = "https://planetarycomputer.microsoft.com/api/stac/v1"
MAX_ITEMS = 10


def search(lat: float, lon: float, start: datetime, end: datetime, max_cloud: float = 30) -> dict:
    from pystac_client import Client

    items = (
        Client.open(STAC)
        .search(
            collections=["sentinel-2-l2a"],
            intersects={"type": "Point", "coordinates": [lon, lat]},
            datetime=f"{start.isoformat()}/{end.isoformat()}",
            query={"eo:cloud_cover": {"lt": max_cloud}},
            sortby=[{"field": "eo:cloud_cover", "direction": "asc"}],
            max_items=MAX_ITEMS,
        )
        .items()
    )
    scenes = [
        {
            "id": it.id,
            "time": it.datetime.strftime("%Y-%m-%dT%H:%MZ") if it.datetime else None,
            "cloud_pct": round(it.properties.get("eo:cloud_cover", 0), 1),
            "thumbnail": (
                it.assets.get("rendered_preview") or it.assets.get("preview") or type("x", (), {"href": None})
            ).href,
        }
        for it in items
    ]
    return {"total": len(scenes), "scenes": scenes, "note": "광학 영상 — 구름·야간에는 배가 안 보일 수 있음"}
