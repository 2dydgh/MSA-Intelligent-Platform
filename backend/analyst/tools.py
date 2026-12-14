"""분석 에이전트 도구 — 등록·인자 검증·결과 id(rid). 도구는 실패해도 예외를 던지지 않고 {"ok": False, "error"} 를 돌려준다
(LLM 이 이유를 읽고 고치게). 실시간 도구는 Ctx 의 스냅샷(선박 목록·위성 궤도·기준 시각)을 본다 — 평가가 같은 시점을 얼릴 수 있게.

kind: read(조회·분석) · ui(화면 액션) · request(사람이 눌러야 실행되는 카드 — 여기선 아무것도 보내지 않는다).
"""

import asyncio
import math
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta

from backend.services import ais_stream, collision_analyzer, port_search, satellite_tracker

from . import analytics, db, evidence, identity, imagery, places, satpass

MAX_EVENTS = 50
TOOL_S = 30  # 도구 하나의 상한(DB 25 s·외부 영상 검색 등)
MAX_SHIPS = 50


@dataclass
class Ctx:
    now: datetime
    vessels: list[dict] | None = None  # None 이면 실시간 피드에서(처음 쓸 때 한 번)
    gps: list[dict] | None = None  # None 이면 위성 캐시에서
    collisions: dict | None = None  # None 이면 충돌 탭과 같은 캐시에서 {distance, ml, ml_available}
    results: dict[str, dict] = field(default_factory=dict)
    cards: list[dict] = field(default_factory=list)
    actions: list[dict] = field(default_factory=list)
    replay: bool = False  # 이력 재생 — now 이후 기록·실시간 피드 금지(감시 루프)
    screen: dict = field(default_factory=dict)  # 브라우저가 보낸 화면 상태(roll_viewer·route 등)
    ui: bool = True  # 화면이 받는 차례인가 — 감시 조사(브라우저 없음)는 False 라 화면 도구를 숨기고 막는다

    def _no_live(self):
        if self.replay:
            raise ToolError("재생 중엔 실시간 피드를 쓸 수 없음 — 이력 도구(track_history 등)로")

    async def live(self) -> list[dict]:
        self._no_live()
        if self.vessels is None:  # 30k 척 목록 만들기는 이벤트 루프 밖에서(CLAUDE.md)
            self.vessels = await asyncio.to_thread(ais_stream.get_ais_vessels)
        return self.vessels

    def collision_risks(self) -> dict:
        self._no_live()
        if self.collisions is None:
            self.collisions = {
                "distance": collision_analyzer.get_distance_risks(),
                "ml": collision_analyzer.get_ml_risks(),
                "ml_available": collision_analyzer.get_ml_available(),
            }
        return self.collisions

    async def satellites(self) -> list[dict]:
        self._no_live()
        if self.gps is None:
            self.gps = await asyncio.to_thread(satellite_tracker.classified_gp)
        return self.gps


@dataclass
class Tool:
    name: str
    description: str
    parameters: dict
    fn: object
    kind: str = "read"
    live: bool = False  # 실시간 상태를 보는 도구 — 재생 중 금지
    screen: bool = False  # 화면을 바꾸는 도구(screen.py) — 재생 감시 중 금지


TOOLS: dict[str, Tool] = {}


class ToolError(ValueError):
    pass


class BadArgs(ToolError):
    """인자 형식 오류(LLM 의 잘못된 도구 호출) — 평가에서 따로 센다"""


def tool(name, description, props, required=(), kind="read", live=False, screen=False):
    def deco(fn):
        TOOLS[name] = Tool(
            name,
            description,
            {"type": "object", "properties": props, "required": list(required)},
            fn,
            kind,
            live,
            screen,
        )
        return fn

    return deco


def openai_schemas(screen: bool = True) -> list[dict]:
    return [
        {"type": "function", "function": {"name": t.name, "description": t.description, "parameters": t.parameters}}
        for t in TOOLS.values()
        if screen or not t.screen
    ]


# ── 인자 ──
_TYPES = {"number": (int, float), "integer": int, "string": str, "array": list, "boolean": bool}


def _validate(t: Tool, args: dict):
    if not isinstance(args, dict):
        raise BadArgs("인자는 객체여야 합니다")
    for k in t.parameters["required"]:
        if args.get(k) is None:
            raise BadArgs(f"필수 인자 없음: {k}")
    for k, v in args.items():
        spec = t.parameters["properties"].get(k)
        if spec is None:
            raise BadArgs(f"모르는 인자: {k}")
        if (
            v is not None
            and not isinstance(v, _TYPES[spec["type"]])
            or isinstance(v, bool)
            and spec["type"] != "boolean"
        ):
            raise BadArgs(f"{k} 는 {spec['type']} 이어야 합니다")
        if "enum" in spec and v not in spec["enum"]:
            raise BadArgs(f"{k} 는 {spec['enum']} 중 하나")


def _time(s: str) -> datetime:
    try:
        t = datetime.fromisoformat(s)
    except ValueError as e:
        raise BadArgs(f"시각 형식 오류: {s} (ISO 8601, 예 2026-06-16T00:00Z)") from e
    return t if t.tzinfo else t.replace(tzinfo=UTC)  # 시간대 없으면 UTC


def _area(a) -> tuple[float, float, float, float]:
    if not (isinstance(a, list) and len(a) == 4 and all(isinstance(x, (int, float)) for x in a)):
        raise BadArgs("area 는 [남, 서, 북, 동] 숫자 네 개")
    return tuple(float(x) for x in a)


def _iso(epoch: float) -> str:
    return datetime.fromtimestamp(epoch, tz=UTC).strftime("%Y-%m-%dT%H:%MZ")


def _ports_near(area, km=20) -> list[tuple[float, float]]:
    port_search._load_ports()
    s, w, n, e = area
    pad = km / 111.32
    return [
        (p["lat"], p["lng"])
        for p in port_search._ports
        if s - pad <= p["lat"] <= n + pad and w - pad * 2 <= p["lng"] <= e + pad * 2
    ]


def _events(evs: list[dict], key, times=("start_t", "end_t")) -> dict:
    top = sorted(evs, key=key, reverse=True)[:MAX_EVENTS]
    for ev in top:
        for k in times:
            if k in ev:
                ev[k.replace("_t", "_time")] = _iso(ev.pop(k))
    return {"total": len(evs), "shown": len(top), "events": top}


async def call(ctx: Ctx, name: str, args: dict) -> dict:
    rid = f"r{len(ctx.results) + 1}"
    t = TOOLS.get(name)
    try:
        if t is None:
            raise BadArgs(f"모르는 도구: {name}")
        _validate(t, args)
        if t.screen and (ctx.replay or not ctx.ui):
            raise BadArgs("감시 조사 중엔 화면을 바꾸지 않음")
        if ctx.replay:
            if t.live:
                raise BadArgs("재생 중엔 실시간 도구를 쓸 수 없음 — 이력 도구로")
            if args.get("end") and _time(args["end"]) > ctx.now:
                raise BadArgs(f"재생 시각({ctx.now:%Y-%m-%dT%H:%MZ}) 이후 기록은 볼 수 없음 — end 를 그 전으로")
        data = await asyncio.wait_for(t.fn(ctx, **args), timeout=TOOL_S)
        out = {"rid": rid, "ok": True, "data": data}
        if isinstance(data, dict) and (act := evidence.draw_action(rid, name, data)):
            ctx.actions.append(act)
    except TimeoutError:
        out = {"rid": rid, "ok": False, "error": f"도구 시간 초과({TOOL_S} s) — 범위를 줄이거나 나중에 다시"}
    except (ToolError, db.RangeError, db.OutOfHistory, db.HistoryUnavailable) as e:
        out = {"rid": rid, "ok": False, "error": str(e), **({"bad_args": True} if isinstance(e, BadArgs) else {})}
    except Exception as e:  # 도구 버그도 루프를 죽이지 않는다 — 결과로 보이고 평가에서 잡힌다
        out = {"rid": rid, "ok": False, "error": f"도구 내부 오류: {type(e).__name__}: {e}"}
    ctx.results[rid] = {"tool": name, "args": args, **{k: v for k, v in out.items() if k != "rid"}}
    return out


# ── 도구 ──
_AREA = {
    "type": "array",
    "description": "[남, 서, 북, 동] 위경도. resolve_place·area_around 로 구한다. 한 변 최대 100 km",
}
_START = {"type": "string", "description": "시작 시각 ISO 8601 UTC (예 2026-06-16T00:00Z). 기간 최대 7 일"}
_END = {"type": "string", "description": "끝 시각 ISO 8601 UTC"}


@tool(
    "resolve_place",
    "지명(예: 부산 앞바다, 대한해협, 여수항)을 좌표와 기본 반경으로. 좌표를 직접 지어내지 말고 이걸 쓴다",
    {"name": {"type": "string"}},
    ["name"],
)
async def _resolve_place(ctx, name):
    p = places.resolve_place(name)
    if p is None:
        raise ToolError(f"모르는 지명: {name} — 위경도를 사용자에게 물어보세요")
    return p


@tool(
    "area_around",
    "중심(지명·MMSI·위경도)과 반경으로 분석 해역 [남, 서, 북, 동]을 만든다",
    {
        "place": {"type": "string"},
        "mmsi": {"type": "integer"},
        "lat": {"type": "number"},
        "lon": {"type": "number"},
        "radius_km": {"type": "number", "description": "반경 km, 최대 50"},
    },
)
async def _area_around(ctx, place=None, mmsi=None, lat=None, lon=None, radius_km=None):
    if place:
        p = places.resolve_place(place)
        if p is None:
            raise ToolError(f"모르는 지명: {place}")
        lat, lon, radius_km = p["lat"], p["lon"], radius_km or p["radius_km"]
    elif mmsi is not None:
        v = next((v for v in await ctx.live() if v["mmsi"] == mmsi), None)
        if v is None:
            raise ToolError(f"지금 떠 있지 않은 MMSI: {mmsi}")
        lat, lon = v["lat"], v["lng"]
    if lat is None or lon is None:
        raise ToolError("place, mmsi, lat·lon 중 하나가 필요합니다")
    r = min(float(radius_km or 20), 50.0)
    return {"area": [round(x, 4) for x in places.area_around(lat, lon, r)], "center": [lat, lon], "radius_km": r}


def _in(area, lat, lon):
    s, w, n, e = area
    return s <= lat <= n and w <= lon <= e


@tool(
    "search_ships",
    "지금 떠 있는 선박(실시간 AIS) 검색. 해역·선종·국적으로 거른다",
    {
        "area": _AREA,
        "type": {
            "type": "string",
            "enum": ["cargo", "tanker", "passenger", "fishing", "tug", "yacht", "military_vessel", "unknown"],
        },
        "country": {"type": "string", "description": "영문 국가명(예 South Korea, China)"},
        "limit": {"type": "integer"},
    },
    live=True,
)
async def _search_ships(ctx, area=None, type=None, country=None, limit=20):
    a = _area(area) if area is not None else None
    hit = [
        v
        for v in await ctx.live()
        if (a is None or _in(a, v["lat"], v["lng"]))
        and (type is None or v["type"] == type)
        and (country is None or v.get("country", "").lower() == country.lower())
    ]
    keep = ("mmsi", "name", "type", "lat", "lng", "sog", "cog", "country", "destination")
    return {"total": len(hit), "ships": [{k: v.get(k) for k in keep} for v in hit[: min(limit, MAX_SHIPS)]]}


@tool(
    "get_ship",
    "실시간 선박 한 척의 위치·정적 정보(선명·호출부호·IMO·목적지·길이·폭·흘수). MMSI 또는 선명",
    {"mmsi": {"type": "integer"}, "name": {"type": "string"}},
    live=True,
)
async def _get_ship(ctx, mmsi=None, name=None):
    v = next(
        (
            v
            for v in await ctx.live()
            if (mmsi is not None and v["mmsi"] == mmsi)
            or (name and v.get("name", "").strip().lower() == name.strip().lower())
        ),
        None,
    )
    if v is None:
        raise ToolError("지금 떠 있는 배 중에 없음 — 이력은 track_history 로")
    return v


@tool(
    "track_history",
    "과거 항적(이력 DB): 간추린 점·이동 거리·최대 속력·끊김 수·기록 간격",
    {"mmsi": {"type": "integer"}, "start": _START, "end": _END},
    ["mmsi", "start", "end"],
)
async def _track_history(ctx, mmsi, start, end):
    pts = await db.fetch_track(str(mmsi), _time(start), _time(end))
    s = await asyncio.to_thread(analytics.track_summary, pts)
    s["impossible_moves"] = len(identity.impossible_moves(pts))
    for k in ("start_t", "end_t"):
        if k in s:
            s[k.replace("_t", "_time")] = _iso(s.pop(k))
    s["points"] = [[_iso(p[0]), round(p[1], 5), round(p[2], 5), p[3]] for p in s["points"]]
    return {"mmsi": str(mmsi), **s}


WITNESS_PAD_SPAN = timedelta(hours=24)  # 이보다 긴 끊김 질의는 증인용 여백 없이(원래 해역 안 배만 증인)


@tool(
    "find_ais_gaps",
    "해역·기간 안에서 AIS 가 끊긴 사건(이력 DB). 끊긴 사이 0.5 km 이상 움직인 것만(서 있던 배의 수신 공백은 stationary_gaps 로 따로 셈). 끊긴 사이 필요한 속력이 물리적으로 불가능하면 implausible. witnessed: 끊긴 동안 근처(10 km) 다른 배가 수신됐는가 — 아니면 수신 공백일 수 있음",
    {
        "area": _AREA,
        "start": _START,
        "end": _END,
        "min_gap_min": {"type": "number", "description": "기본 30"},
        "types": {"type": "array", "description": "선종 목록(없으면 전부)"},
    },
    ["area", "start", "end"],
)
async def _find_ais_gaps(ctx, area, start, end, min_gap_min=30, types=None):
    a, t0, t1 = _area(area), _time(start), _time(end)
    db.check_range(a, t0, t1)  # 원래 해역으로 검사 — 넓힌 범위는 pad_area 가 한 변 제한 안으로
    # 증인 배를 찾으려고 사방 10 km 넓혀 한 번에 가져온다. 사건·수집 중단은 원래 사각형 안 항적으로만(재생 결과 그대로).
    # 하루 넘는 질의는 넓히지 않는다 — 면적 2배 넘게 늘면 행 상한(MAX_ROWS)·시간 한도에 걸려 예전에 되던 채팅 질의가 깨짐
    pad = analytics.WITNESS_KM if t1 - t0 <= WITNESS_PAD_SPAN else 0
    wide, kind = await db.fetch_tracks_typed(analytics.pad_area(a, pad, db.MAX_SIDE_KM) if pad else a, t0, t1)
    s_, w_, n_, e_ = a
    tr = {m: q for m, ps in wide.items() if (q := [p for p in ps if s_ <= p[1] <= n_ and w_ <= p[2] <= e_])}
    outages = await asyncio.to_thread(analytics.feed_outages, tr)  # 수집 중단은 모든 배로 판단 — 선종 거르기는 그 뒤에
    if types:
        tr = {m: p for m, p in tr.items() if kind.get(m) in types}
    allg = await asyncio.to_thread(analytics.gaps, tr, min_gap_min, outages, 0)
    evs = [g for g in allg if g["dist_km"] >= analytics.MIN_MOVE_KM]

    def mark():  # 끊김 수 × 넓힌 해역 점 수 — 이벤트 루프 밖에서
        for g in evs:
            g["ship_type"] = kind.get(g["mmsi"])
            g["witnessed"] = analytics.witnessed(g, wide)

    await asyncio.to_thread(mark)
    r = _events(
        evs, key=lambda g: (g["implausible"], g["dist_km"]), times=("lost_t", "back_t")
    )  # 끊긴 사이 많이 움직인 것부터
    r["feed_outages"] = [[_iso(a), _iso(b)] for a, b in outages][:20]
    r["stationary_gaps"] = len(allg) - len(evs)  # 끊긴 사이 0.5 km 미만 이동 — 정박 중 수신 공백, 끊김 사건 아님
    return r


@tool(
    "find_encounters",
    "해상 조우(두 배가 500 m 안·2시간 이상·2노트 미만·항구 10 km 밖, GFW 정의). 환적 '의심 지표'일 뿐 판정 아님",
    {"area": _AREA, "start": _START, "end": _END},
    ["area", "start", "end"],
)
async def _find_encounters(ctx, area, start, end):
    a = _area(area)
    tr = await db.fetch_tracks(a, _time(start), _time(end))
    evs = await asyncio.to_thread(analytics.encounters, tr, _ports_near(a))
    return _events(evs, key=lambda e: e["hours"])


@tool(
    "find_loitering",
    "배회(한 배가 2노트 미만으로 오래 머묾, 항구 10 km 밖). 의심 지표일 뿐 판정 아님",
    {"area": _AREA, "start": _START, "end": _END, "min_hours": {"type": "number", "description": "기본 2"}},
    ["area", "start", "end"],
)
async def _find_loitering(ctx, area, start, end, min_hours=2):
    a = _area(area)
    tr = await db.fetch_tracks(a, _time(start), _time(end))
    evs = await asyncio.to_thread(analytics.loitering, tr, _ports_near(a), 2, min_hours)
    return _events(evs, key=lambda e: e["hours"])


@tool(
    "check_identity",
    "신원 검사: MMSI 국가 코드, IMO 검증 숫자, 길이·폭과 선종, (기간을 주면) 이력의 불가능한 이동. 정적 정보는 지금 떠 있는 배만",
    {"mmsi": {"type": "integer"}, "start": _START, "end": _END},
    ["mmsi"],
)
async def _check_identity(ctx, mmsi, start=None, end=None):
    v = None if ctx.replay else next((v for v in await ctx.live() if v["mmsi"] == mmsi), None)
    pts = await db.fetch_track(str(mmsi), _time(start), _time(end)) if start and end else []
    r = identity.check_identity(v or {"mmsi": mmsi}, pts)  # 떠 있지 않으면 MMSI 형식만(+ 기간을 주면 이력의 이동)
    r["mid_country"] = identity.mid_country(mmsi)
    r["live"] = v is not None
    return r


_SEV = {"danger": 0, "caution": 1, "warning": 2}


def _risk_pair(r: dict) -> dict:
    a, b = r["ship_a"], r["ship_b"]
    out = {
        "mmsi": [a["mmsi"], b["mmsi"]],
        "names": [a.get("name"), b.get("name")],
        "types": [a.get("type"), b.get("type")],
        "lat": round((a["lat"] + b["lat"]) / 2, 4),
        "lon": round((a["lng"] + b["lng"]) / 2, 4),
        "tcpa_min": r.get("tcpa_min"),
        "dcpa_nm": r.get("dcpa_nm"),
        "current_dist_nm": r.get("current_dist_nm"),
    }
    for k in ("severity", "encounter", "risk_level", "risk_label"):
        if k in r:
            out[k] = r[k]
    return out


@tool(
    "get_collision_risks",
    "지금 충돌 위험이 있는 선박 쌍(충돌 분석 탭과 같은 데이터): 거리 기준(DCPA·TCPA 임계값, severity danger·caution·warning)과 "
    "ML 예측. 실시간 피드 기준이라 과거 기간은 못 본다. 해역을 안 주면 전 세계 피드 전체",
    {
        "area": {
            "type": "array",
            "description": "[남, 서, 북, 동] 위경도. 크기 제한 없음 — '아시아'처럼 넓은 범위도 상자로 직접 준다",
        },
        "severity": {"type": "string", "enum": ["danger", "caution", "warning"]},
        "limit": {"type": "integer"},
    },
    live=True,
)
async def _get_collision_risks(ctx, area=None, severity=None, limit=20):
    a = _area(area) if area is not None else None
    risks = ctx.collision_risks()
    keep = lambda r: (
        a is None or _in(a, r["ship_a"]["lat"], r["ship_a"]["lng"]) or _in(a, r["ship_b"]["lat"], r["ship_b"]["lng"])
    )
    n = min(limit, MAX_SHIPS)
    dist = sorted(
        (r for r in risks["distance"] if keep(r) and (severity is None or r.get("severity") == severity)),
        key=lambda r: (_SEV.get(r.get("severity"), 9), r.get("tcpa_min") or 0),
    )
    ml = sorted((r for r in risks["ml"] if keep(r)), key=lambda r: -(r.get("risk_level") or 0))
    ml_out = {"total": len(ml), "available": risks["ml_available"], "pairs": [_risk_pair(r) for r in ml[:n]]}
    if not risks["ml_available"]:
        ml_out["note"] = "ML 모델 응답이 없거나 오래됨 — 빈 목록을 '위험 없음'으로 읽지 말 것"
    return {"distance": {"total": len(dist), "pairs": [_risk_pair(r) for r in dist[:n]]}, "ml": ml_out}


@tool(
    "next_satellite_passes",
    "지점 위를 지나는 위성(직하점 통과 근사, 촬영 가능 여부 아님). kind: SAR·optical·any",
    {
        "lat": {"type": "number"},
        "lon": {"type": "number"},
        "hours": {"type": "number", "description": "기본 24, 최대 72"},
        "kind": {"type": "string", "enum": ["SAR", "optical", "any"]},
        "max_ground_km": {"type": "number"},
    },
    ["lat", "lon"],
    live=True,
)
async def _next_satellite_passes(ctx, lat, lon, hours=24, kind="any", max_ground_km=500):
    kinds = {"SAR", "optical"} if kind == "any" else {kind}
    ps = await asyncio.to_thread(
        satpass.passes, await ctx.satellites(), lat, lon, ctx.now, min(float(hours), 72.0), kinds, max_ground_km
    )
    return {
        "from": ctx.now.strftime("%Y-%m-%dT%H:%MZ"),
        "note": satpass.NOTE,
        "total": len(ps),
        "passes": ps[:MAX_EVENTS],
    }


@tool(
    "find_imagery",
    "지점의 Sentinel-2 광학 영상(구름 적은 순). 기간 지정",
    {
        "lat": {"type": "number"},
        "lon": {"type": "number"},
        "start": _START,
        "end": _END,
        "max_cloud": {"type": "number", "description": "구름 % 상한, 기본 30"},
    },
    ["lat", "lon", "start", "end"],
)
async def _find_imagery(ctx, lat, lon, start, end, max_cloud=30):
    return await asyncio.to_thread(imagery.search, lat, lon, _time(start), _time(end), max_cloud)


@tool(
    "show_on_map",
    "지도를 그 지점으로 이동해 보여 준다",
    {"lat": {"type": "number"}, "lon": {"type": "number"}, "label": {"type": "string"}, "zoom": {"type": "number"}},
    ["lat", "lon"],
    kind="ui",
)
async def _show_on_map(ctx, lat, lon, label="", zoom=11):
    a = {"action": "fly_to", "lat": lat, "lon": lon, "zoom": zoom, "label": label}
    ctx.actions.append(a)
    return {"shown": True}


@tool(
    "request_unitower_search",
    "UniTower(무인체 C2)에 확인 수색을 요청하는 카드를 사용자에게 올린다. 실제 전송은 사용자가 누를 때",
    {"mmsi": {"type": "integer"}, "reason": {"type": "string"}},
    ["mmsi"],
    kind="request",
    live=True,
)
async def _request_unitower_search(ctx, mmsi, reason=""):
    dark = next((d for d in ais_stream.get_dark_vessels() if d["mmsi"] == mmsi), None) if ctx.vessels is None else None
    v = next((v for v in await ctx.live() if v["mmsi"] == mmsi), None)
    if dark:
        cue = {
            "mmsi": mmsi,
            "name": dark["name"],
            "lat": dark["lat"],
            "lng": dark["lng"],
            "sog": dark["sog"],
            "cog": dark["cog"],
            "minutes_dark": min(dark["minutes_dark"], 720),
        }
    elif v:
        cue = {
            "mmsi": mmsi,
            "name": v.get("name", ""),
            "lat": v["lat"],
            "lng": v["lng"],
            "sog": v.get("sog", 0),
            "cog": v.get("cog", 0),
            "minutes_dark": 0,
        }
    else:  # 이번 조사의 끊김 결과에서 마지막 위치
        g = next(
            (
                e
                for r in ctx.results.values()
                if r.get("ok") and r["tool"] == "find_ais_gaps"
                for e in r["data"]["events"]
                if e["mmsi"] == str(mmsi)
            ),
            None,
        )
        if g is None:
            raise ToolError("지금 위치를 모름 — 떠 있는 배이거나 이번 조사의 AIS 끊김 결과에 있어야 함")
        mins = (ctx.now - _time(g["back_time"])).total_seconds() / 60
        cue = {
            "mmsi": mmsi,
            "name": "",
            "lat": g["back_lat"],
            "lng": g["back_lon"],
            "sog": 0.0,
            "cog": 0.0,
            "minutes_dark": min(max(mins, 0), 720),
        }
    card = {"kind": "unitower_cue", "title": f"{cue['name'] or mmsi} UniTower 확인 수색", "reason": reason, "cue": cue}
    ctx.cards.append(card)
    return {"card": card, "status": "사용자 확인 대기"}


# ── 충돌 조사용(부산 VTS 위험 조우) ──
ANCHORAGES_PATH = "var/vts/anchorages.json"  # python -m backend.vts.backtest 가 만든다. 없으면 정박지 판단 없이


def _anchorage_cells() -> set:
    from backend.vts import anchorages

    try:
        return anchorages.load(ANCHORAGES_PATH)
    except (OSError, ValueError):
        return set()


@tool(
    "pair_context",
    "두 배의 최근 30분 맥락(이력 DB, 기준 시각 기준): 선종·최근 10분 회피 기동(침로 변화·속력 변화)·최근 5분 거리 추이·"
    "예인선 포함·정박지 안. 충돌 경보가 진짜 위험인지 정상 작업인지 가를 때 먼저 쓴다",
    {"mmsi_a": {"type": "integer"}, "mmsi_b": {"type": "integer"}},
    ["mmsi_a", "mmsi_b"],
)
async def _pair_context(ctx, mmsi_a, mmsi_b):
    from backend.vts.context import pair_context

    end, start = ctx.now, ctx.now - timedelta(minutes=30)
    ta, tb = await asyncio.gather(db.fetch_track(str(mmsi_a), start, end), db.fetch_track(str(mmsi_b), start, end))
    kinds = {}
    if ta:
        la, lo = ta[-1][1], ta[-1][2]
        _, kinds = await db.fetch_tracks_typed(
            (la - 0.05, lo - 0.05, la + 0.05, lo + 0.05), end - timedelta(minutes=10), end
        )
    out = await asyncio.to_thread(
        pair_context, ta, tb, kinds.get(str(mmsi_a), "unknown"), kinds.get(str(mmsi_b), "unknown"), _anchorage_cells()
    )
    if "error" in out:
        raise ToolError(out["error"])
    return {"mmsi_a": str(mmsi_a), "mmsi_b": str(mmsi_b), **out}


@tool(
    "hazards_near",
    "지점 근처의 정적 위험 구역(협수로·항로 교차·항만 진입로)",
    {"lat": {"type": "number"}, "lon": {"type": "number"}, "radius_km": {"type": "number"}},
    ["lat", "lon"],
)
async def _hazards_near(ctx, lat, lon, radius_km=5):
    from shapely.geometry import Point as SPoint

    from backend.services import static_hazards

    zone = SPoint(lon, lat).buffer(radius_km / (111.32 * max(math.cos(math.radians(lat)), 0.1)))
    return {
        "hazards": [
            {"name": f["properties"]["name"], "category": f["properties"]["category"]}
            for f in static_hazards.intersecting(zone)
        ]
    }


@tool(
    "weather_at",
    "지점의 지금 기상(파고·파주기·파향·풍속, open-meteo). 실시간 전용 — 과거 시각 기상은 없다",
    {"lat": {"type": "number"}, "lon": {"type": "number"}},
    ["lat", "lon"],
    live=True,
)
async def _weather_at(ctx, lat, lon):
    if datetime.now(UTC) - ctx.now > timedelta(hours=1):
        raise ToolError("기상은 실시간 전용 — 과거 시각 없음")
    import httpx

    q = f"latitude={lat:.3f}&longitude={lon:.3f}"
    async with httpx.AsyncClient(timeout=10) as c:  # 위경도만 보낸다
        m, w = await asyncio.gather(
            c.get(f"https://marine-api.open-meteo.com/v1/marine?{q}&current=wave_height,wave_period,wave_direction"),
            c.get(f"https://api.open-meteo.com/v1/forecast?{q}&current=wind_speed_10m&wind_speed_unit=kn"),
        )
    if m.status_code != 200 or w.status_code != 200:
        raise ToolError(f"기상 조회 실패({m.status_code}/{w.status_code})")
    mc, wc = m.json().get("current", {}), w.json().get("current", {})
    return {
        "time": mc.get("time"),
        "wave_height_m": mc.get("wave_height"),
        "wave_period_s": mc.get("wave_period"),
        "wave_direction_deg": mc.get(
            "wave_direction"
        ),  # 파도가 오는 방위(0=북) — 횡요각 시나리오 wave_direction 에 그대로
        "wind_kn": wc.get("wind_speed_10m"),
        "source": "open-meteo 현재값(격자 근사)",
    }


@tool(
    "ports_near",
    "지점 근처 항만(가까운 순, km)",
    {"lat": {"type": "number"}, "lon": {"type": "number"}, "radius_km": {"type": "number"}},
    ["lat", "lon"],
)
async def _ports_near_tool(ctx, lat, lon, radius_km=10):
    port_search._load_ports()
    ps = [
        {"name": p["name"], "km": round(_haversine_nm_km(lat, lon, p["lat"], p["lng"]), 1)} for p in port_search._ports
    ]
    return {"ports": sorted((p for p in ps if p["km"] <= radius_km), key=lambda p: p["km"])[:10]}


def _haversine_nm_km(la1, lo1, la2, lo2) -> float:
    return collision_analyzer._haversine_nm(la1, lo1, la2, lo2) * 1.852


from . import screen as _screen  # noqa: F401  — 화면 조작 도구 등록
