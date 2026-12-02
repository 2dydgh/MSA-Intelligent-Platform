"""분석 함수 정밀도 표본 검토 화면 — 사건을 무작위로 뽑아 위성 지도 위 항적 + 판정에 필요한 사실을 함께 보여 준다.

  python -m eval.analyst.review      # → var/eval/review.html (개별 MMSI 포함 — 커밋 안 함)

도구(상위 50개만 돌려줌)가 아니라 분석 함수를 직접 불러 전체 사건에서 뽑는다 — 순위 편향 없음.
사건마다 자동 계산: 끊김 = 그 시간 근처(10 km)에서 신호가 잡힌 다른 배 수(0 이면 수신 문제 의심) · 항구 거리,
배회 = 속력 · 머문 범위 · 항구 거리, 조우 = 두 배 거리의 시간 변화.
"""
import asyncio
import json
import random
import statistics
from datetime import datetime, timezone

from backend.analyst import analytics, db
from backend.analyst.identity import haversine_km
from backend.analyst.tools import Ctx, _ports_near, call
from backend.services import port_search

from . import truth

SEED = 20261201
N = 20
START, END = datetime(2026, 6, 15, tzinfo=timezone.utc), datetime(2026, 6, 19, tzinfo=timezone.utc)
PAD_S = 7200
NEAR_KM = 10


def _iso(t: float) -> str:
    return datetime.fromtimestamp(t, tz=timezone.utc).strftime("%m-%d %H:%M")


def _port_km(lat, lon) -> tuple[float, str]:
    port_search._load_ports()
    p = min(port_search._ports, key=lambda p: haversine_km(lat, lon, p["lat"], p["lng"]))
    return round(haversine_km(lat, lon, p["lat"], p["lng"]), 1), p.get("name", "?")


def _slice(pts, a, b, cap=400):
    s = [p for p in pts if a - PAD_S <= p[0] <= b + PAD_S]
    step = max(1, len(s) // cap)
    return [[round(p[1], 5), round(p[2], 5), p[0], round(p[3], 1)] for p in s[::step]]


def _heard_near(tracks, me, lats_lons, a, b) -> int:
    """a–b 사이에 지점들 반경 NEAR_KM 안에서 기록된 다른 배 수"""
    n = 0
    for m, pts in tracks.items():
        if m == me:
            continue
        if any(a < p[0] < b and any(haversine_km(p[1], p[2], la, lo) < NEAR_KM for la, lo in lats_lons) for p in pts):
            n += 1
    return n


def _gap(tracks, e):
    a, b = e["lost_t"], e["back_t"]
    pos = [(e["lost_lat"], e["lost_lon"]), (e["back_lat"], e["back_lon"])]
    during = _heard_near(tracks, e["mmsi"], pos, a, b)
    before = _heard_near(tracks, e["mmsi"], pos, a - 3600, a)
    pk, pn = _port_km(*pos[0])
    if during == 0 and before > 0:
        hint = "주변 배들도 같이 조용해짐 → 수신 문제일 가능성 큼(→ 틀림 쪽)"
    elif during == 0:
        hint = "주변에 비교할 배가 없음 → 판단 어려움"
    else:
        hint = f"그 시간 주변 {during}척은 신호가 잡힘 → 이 배만 끊김(→ 맞음 쪽)"
    return {"kind": "끊김", "ids": [e["mmsi"]], "a": a, "b": b,
            "title": f"끊김 {e['gap_min']}분 · {e['dist_km']} km 이동 · 필요 {e['required_kn']} 노트",
            "facts": [f"끊긴 시간 {_iso(a)}–{_iso(b)} UTC",
                      f"그 시간 근처 {NEAR_KM} km 에서 신호 잡힌 다른 배: {during}척 (직전 1시간: {before}척)",
                      f"끊긴 곳에서 가장 가까운 항구: {pn} {pk} km"],
            "hint": hint, "q": "이 배가 실제로 신호를 끊은 것으로 보이나요? (수신 문제·항구 안이면 '틀림')",
            "tracks": [_slice(tracks[e["mmsi"]], a, b)], "mark": pos}


def _loiter(tracks, e):
    a, b = e["start_t"], e["end_t"]
    pts = [p for p in tracks[e["mmsi"]] if a <= p[0] <= b]
    lat, lon = statistics.median(p[1] for p in pts), statistics.median(p[2] for p in pts)
    spread = max(haversine_km(lat, lon, p[1], p[2]) for p in pts)
    kn = [p[3] for p in pts]
    pk, pn = _port_km(lat, lon)
    hint = ("항구 가까움 → 정박·대기일 가능성(→ 틀림 쪽)" if pk < 12 else
            "속력 기록이 비어 0 으로 잡혔을 수 있음" if sum(k == 0 for k in kn) > 0.9 * len(kn) else
            "항구 밖에서 느리게 머묾(→ 맞음 쪽)")
    return {"kind": "배회", "ids": [e["mmsi"]], "a": a, "b": b,
            "title": f"배회 {e['hours']}시간",
            "facts": [f"구간 {_iso(a)}–{_iso(b)} UTC",
                      f"속력 중앙값 {statistics.median(kn):.1f} 노트 · 최대 {max(kn):.1f} 노트 · 기록 {len(pts)}개",
                      f"머문 범위(중심에서 최대) {spread:.1f} km",
                      f"가장 가까운 항구: {pn} {pk} km"],
            "hint": hint, "q": "항구 밖에서 의미 있게 머문 것으로 보이나요? (정박지 대기·속력 기록 없음이면 '틀림')",
            "tracks": [_slice(tracks[e["mmsi"]], a, b)], "mark": [(lat, lon)]}


def _encounter(tracks, e):
    a, b = e["start_t"], e["end_t"]
    ba, bb = analytics._bins(tracks[e["a"]]), analytics._bins(tracks[e["b"]])
    dist = [(k * analytics.BIN_S, haversine_km(ba[k][0], ba[k][1], bb[k][0], bb[k][1]) * 1000)
            for k in sorted(set(ba) & set(bb)) if a - PAD_S <= k * analytics.BIN_S <= b + PAD_S]
    inside = [d for t, d in dist if a <= t <= b]
    pk, pn = _port_km(tracks[e["a"]][0][1], tracks[e["a"]][0][2])
    return {"kind": "조우", "ids": [e["a"], e["b"]], "a": a, "b": b,
            "title": f"조우 {e['hours']}시간",
            "facts": [f"구간 {_iso(a)}–{_iso(b)} UTC",
                      f"두 배 거리: 구간 중 중앙값 {statistics.median(inside):.0f} m · 최대 {max(inside):.0f} m" if inside else "구간 중 거리 계산 못 함",
                      f"가장 가까운 항구: {pn} {pk} km"],
            "hint": "두 배가 나란히 머문 그림이면 맞음, 같은 정박지에 따로 서 있던 거면 틀림",
            "q": "두 배가 서로 만난 것으로 보이나요?",
            "dist": [[t, round(d)] for t, d in dist],
            "tracks": [_slice(tracks[e["a"]], a, b), _slice(tracks[e["b"]], a, b)], "mark": []}


async def main():
    vessels, gps = await truth.build_snapshot(), truth.satellites()
    rng = random.Random(SEED)
    pools = {"끊김": [], "배회": [], "조우": []}
    for place in ("부산 앞바다", "인천 앞바다"):
        c = Ctx(now=truth.NOW, vessels=vessels, gps=gps)
        area = (await call(c, "area_around", {"place": place, "radius_km": 20}))["data"]["area"]
        tr = await db.fetch_tracks(area, START, END)
        ports = _ports_near(area)
        out = await asyncio.to_thread(analytics.feed_outages, tr)
        pools["끊김"] += [(place, tr, _gap, e) for e in analytics.gaps(tr, 30, out)]
        pools["배회"] += [(place, tr, _loiter, e) for e in analytics.loitering(tr, ports)]
        pools["조우"] += [(place, tr, _encounter, e) for e in analytics.encounters(tr, ports)]
    items = []
    for kind, pool in pools.items():
        for place, tr, fn, e in rng.sample(pool, min(N, len(pool))):
            items.append({**await asyncio.to_thread(fn, tr, e), "place": place, "pool": len(pool)})
    for i, it in enumerate(items, 1):
        it["n"] = i
    page = PAGE.replace("__DATA__", json.dumps(items, ensure_ascii=False).replace("</", "<\\/"))
    (truth.VAR / "review.html").write_text(page)
    print("review.html", {k: sum(1 for x in items if x["kind"] == k) for k in pools}, {k: len(v) for k, v in pools.items()})


PAGE = r"""<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>분석 사건 표본 검토</title>
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css">
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
<style>
body{font:14px/1.5 system-ui,sans-serif;background:#0f1218;color:#dde;margin:0;padding:16px}
h1{font-size:18px;margin:0 0 4px} .sub{color:#9aa;margin:0 0 12px}
.bar{position:sticky;top:0;z-index:1000;background:#0f1218;padding:8px 0;border-bottom:1px solid #263040;margin-bottom:12px}
button{background:#2f6fed;color:#fff;border:0;border-radius:6px;padding:6px 12px;cursor:pointer}
.c{display:grid;grid-template-columns:380px 1fr;gap:14px;background:#171c25;border-radius:10px;padding:12px;margin-bottom:12px}
.map{height:300px;border-radius:8px}
.k{display:inline-block;font-size:12px;padding:1px 8px;border-radius:10px;background:#263040;margin-right:6px}
.t{font-weight:600} ul{margin:6px 0;padding-left:18px}
.hint{background:#1f2a1f;border-left:3px solid #5fae5f;padding:4px 8px;margin:6px 0;font-size:13px}
.q{margin-top:8px;font-weight:600} label{margin-right:14px;cursor:pointer}
.c.done{outline:1px solid #2f6fed55} svg{background:#0d1118;border-radius:6px}
@media(max-width:760px){.c{grid-template-columns:1fr}}
</style></head><body>
<h1>분석 사건 표본 검토</h1>
<p class="sub">2026-06-15–18 · 부산·인천 앞 반경 20 km · 종류마다 전체 사건에서 무작위 20건(조우는 전부).
파랑·주황 = 배 항적(굵은 부분 = 사건 구간). 노란 동그라미: 끊김은 신호가 끊긴 마지막 위치와 다시 잡힌 첫 위치(사이의 굵은 직선은 실제 경로가 아니라 직선 거리), 배회는 머문 곳의 중심. 끊김은 끊긴 사이 0.5 km 이상 움직인 것만(서 있던 배의 수신 공백은 뺌). 초록 상자의 '쪽'은 자동 계산이 가리키는 방향일 뿐 — 지도를 보고 직접 판정하세요.</p>
<div class="bar"><span id="cnt"></span> <button id="copy">결과 복사</button> <span id="msg"></span></div>
<div id="list"></div>
<script>
const D = __DATA__;
const KEY = 'review-judgments';
let J = {}; try { J = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) {}
const fmt = t => new Date(t * 1000).toISOString().slice(5, 16).replace('T', ' ');
function distSvg(d, a, b) {
  if (!d || !d.length) return '';
  const W = 360, H = 90, t0 = d[0][0], t1 = d[d.length - 1][0] || t0 + 1, mx = Math.max(1000, ...d.map(x => x[1]));
  const X = t => 30 + (t - t0) / (t1 - t0 || 1) * (W - 40), Y = v => H - 14 - v / mx * (H - 24);
  const line = d.map((x, i) => (i ? 'L' : 'M') + X(x[0]).toFixed(1) + ',' + Y(x[1]).toFixed(1)).join('');
  return `<div style="font-size:12px;color:#9aa">두 배 거리(m) — 회색 띠 = 조우 구간, 점선 = 500 m</div>
  <svg width="${W}" height="${H}"><rect x="${X(a)}" y="0" width="${Math.max(1, X(b) - X(a))}" height="${H}" fill="#ffffff14"/>
  <line x1="30" x2="${W - 10}" y1="${Y(500)}" y2="${Y(500)}" stroke="#e07b39" stroke-dasharray="4,3"/>
  <path d="${line}" stroke="#7fb0ff" fill="none" stroke-width="1.5"/>
  <text x="2" y="12" fill="#9aa" font-size="10">${Math.round(mx)}</text><text x="2" y="${H - 4}" fill="#9aa" font-size="10">0</text></svg>`;
}
function count() {
  const n = Object.keys(J).length;
  document.getElementById('cnt').textContent = `판정 ${n} / ${D.length}`;
}
const list = document.getElementById('list');
D.forEach(it => {
  const el = document.createElement('div');
  el.className = 'c' + (J[it.n] ? ' done' : '');
  el.innerHTML = `<div><div class="map" id="m${it.n}"></div></div><div>
    <div><span class="k">#${it.n} ${it.kind}</span><span class="t">${it.title}</span></div>
    <div style="color:#9aa;font-size:12px">${it.place} · MMSI ${it.ids.join(' ↔ ')} · 이 종류 전체 ${it.pool}건 중</div>
    <ul>${it.facts.map(f => `<li>${f}</li>`).join('')}</ul>
    <div class="hint">${it.hint}</div>${it.dist ? distSvg(it.dist, it.a, it.b) : ''}
    <div class="q">${it.q}</div>
    ${['맞음', '틀림', '모르겠음'].map(v => `<label><input type="radio" name="j${it.n}" value="${v}" ${J[it.n] === v ? 'checked' : ''}> ${v}</label>`).join('')}
  </div>`;
  list.appendChild(el);
  el.querySelectorAll('input').forEach(r => r.onchange = () => {
    J[it.n] = r.value; el.classList.add('done'); count();
    try { localStorage.setItem(KEY, JSON.stringify(J)); } catch (e) {}
  });
  const map = L.map('m' + it.n, { zoomControl: true, attributionControl: false });
  L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 17 }).addTo(map);
  L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', { maxZoom: 17 }).addTo(map);
  const all = [];
  it.tracks.forEach((tr, i) => {
    const color = i ? '#ff9a4d' : '#5aa2ff';
    const ll = tr.map(p => [p[0], p[1]]); all.push(...ll);
    L.polyline(ll, { color, weight: 1.5, opacity: 0.8 }).addTo(map);
    const seg = tr.filter(p => p[2] >= it.a && p[2] <= it.b).map(p => [p[0], p[1]]);
    if (seg.length > 1) L.polyline(seg, { color, weight: 4 }).addTo(map);
    tr.forEach(p => L.circleMarker([p[0], p[1]], { radius: 2, color, weight: 0, fillOpacity: 0.9 })
      .bindTooltip(`${fmt(p[2])} UTC · ${p[3]} 노트`).addTo(map));
  });
  it.mark.forEach(m => L.circleMarker(m, { radius: 6, color: '#ffd84d', weight: 2, fill: false }).addTo(map));
  if (all.length) map.fitBounds(L.latLngBounds(all).pad(0.2), { maxZoom: 15 });
});
count();
document.getElementById('copy').onclick = () => {
  const s = {};
  D.forEach(it => { const v = J[it.n]; if (!v) return; s[it.kind] = s[it.kind] || { 맞음: 0, 틀림: 0, 모르겠음: 0 }; s[it.kind][v]++; });
  const txt = Object.entries(s).map(([k, v]) => `${k}: 맞음 ${v.맞음} · 틀림 ${v.틀림} · 모르겠음 ${v.모르겠음}`).join('\n')
    + '\n틀림: ' + D.filter(it => J[it.n] === '틀림').map(it => '#' + it.n).join(', ');
  navigator.clipboard.writeText(txt).then(() => document.getElementById('msg').textContent = '복사됨 — 채팅에 붙여 넣어 주세요',
    () => prompt('복사해서 붙여 넣어 주세요', txt));
};
</script></body></html>"""


if __name__ == "__main__":
    asyncio.run(main())
