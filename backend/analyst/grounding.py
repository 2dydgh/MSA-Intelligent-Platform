"""근거 검사 — 최종 답의 MMSI·시각·단위 붙은 숫자가 이번 턴 도구 결과에 실제로 있는지(LLM 이 지어낸 값을 잡는다).

기준(설계 §5-3): MMSI 정확 일치 · 시각 1 분 안(UTC 또는 KST +9 시간) · 숫자는 단위 환산 후 2% 안.
질문에 나온 숫자와 정의 상수(GFW 기준 등)는 근거 있음. 단위 없는 맨숫자(순번 등)는 보지 않는다.
"""

import re
from datetime import UTC, date, datetime, timedelta

from .tools import Ctx

CONSTANTS = {500.0, 2.0, 10.0, 4.0, 20.0, 30.0, 50.0, 100.0, 7.0, 1.852, 60.0, 24.0, 72.0}
REL_TOL = 0.02
KST = timedelta(hours=9)

_MMSI = re.compile(r"(?<!\d)\d{9}(?!\d)")
_ISO = re.compile(r"(20\d\d)-(\d\d)-(\d\d)[T ](\d\d):(\d\d)")
_KO_TIME = re.compile(r"(\d{1,2})월\s*(\d{1,2})일\s*(\d{1,2}):(\d\d)")
_HM = re.compile(r"(\d+)\s*시간\s*(\d+)\s*분")
_KO_DATE = re.compile(r"(\d{1,2})월\s*(\d{1,2})일")
_BARE_DAY = re.compile(r"(?<![\d.])(\d{1,2})일(?![a-zA-Z가-힣])")
_NUM_UNIT = re.compile(r"(\d+(?:\.\d+)?)\s*(노트|kn|knots?|km|㎞|m|미터|분|시간|일|척|건|해리|nm|%|°)(?![a-zA-Z가-힣])")
# 환산: 단위 → 비교에 쓸 배수 후보(도구 결과는 노트·km·분·시간·m 가 섞여 있다)
_SCALES = {
    "분": (1, 1 / 60, 60),
    "시간": (1, 60, 1 / 60),
    "km": (1, 1000, 1 / 1.852),
    "㎞": (1, 1000),
    "m": (1, 1 / 1000),
    "미터": (1, 1 / 1000),
    "해리": (1, 1.852),
    "nm": (1, 1.852),
}


def _walk(x, nums: set, texts: set):
    if isinstance(x, bool):
        return
    if isinstance(x, (int, float)):
        nums.add(float(x))
        texts.add(str(int(x)) if float(x).is_integer() else str(x))
    elif isinstance(x, str):
        texts.add(x)
    elif isinstance(x, dict):
        for v in x.values():
            _walk(v, nums, texts)
    elif isinstance(x, (list, tuple)):
        nums.add(float(len(x)))
        for v in x:
            _walk(v, nums, texts)


def _evidence(ctx: Ctx):
    nums, texts = set(), set()
    for r in ctx.results.values():
        _walk(r.get("data"), nums, texts)
        _walk(r.get("args"), nums, texts)  # 에이전트가 넣은 조회 조건(기간·좌표)도 근거
    mmsis = {m for t in texts for m in _MMSI.findall(t)}
    times = set()
    for t in texts:
        for y, mo, d, h, mi in _ISO.findall(t):
            if dt := _dt(int(y), int(mo), int(d), int(h), int(mi)):
                times.add(dt)
    return nums, mmsis, times


def _dt(y, mo, d, h, mi) -> datetime | None:
    """없는 시각(24:00, 2월 30일 등)은 None — 근거로 쓰지 않고, 답에 있으면 근거 없음"""
    try:
        return datetime(y, mo, d, h, mi, tzinfo=UTC)
    except ValueError:
        return None


def _close(v: float, nums: set) -> bool:
    return any(abs(v - e) <= max(REL_TOL * abs(e), 0.5 if v.is_integer() and abs(e) < 50 else 0) for e in nums)


def _time_ok(t: datetime, times: set) -> bool:
    return any(abs((t - e).total_seconds()) <= 60 or abs((t - KST - e).total_seconds()) <= 60 for e in times)


_THOUSANDS = re.compile(r"(?<=\d),(?=\d{3}(?!\d))")


def ungrounded(answer: str, ctx: Ctx, question: str) -> list[str]:
    answer = _THOUSANDS.sub("", answer)  # 1,574 → 1574
    nums, mmsis, times = _evidence(ctx)
    q_nums = {float(x) for x in re.findall(r"\d+(?:\.\d+)?", question)}
    free = nums | q_nums | CONSTANTS
    bad = [m for m in _MMSI.findall(answer) if m not in mmsis and m not in question]
    bad += [
        f"[{rid}]" for rid in re.findall(r"\[(r\d+)\]", answer) if rid not in ctx.results
    ]  # 없는 결과를 근거로 단 것
    text = answer
    for m in _ISO.finditer(answer):
        dt = _dt(*map(int, m.groups()))
        if dt is None or not _time_ok(dt, times):
            bad.append(m.group(0))
    text = _ISO.sub(" ", text)
    year = min(times).year if times else ctx.now.year
    for m in _KO_TIME.finditer(text):
        dt = _dt(year, *map(int, m.groups()))
        if dt is None or not _time_ok(dt, times):
            bad.append(m.group(0))
    text = _KO_TIME.sub(" ", text)
    # 시각 없는 날짜("6월 16일") — '16일(기간)' 로 읽지 않는다. 도구 결과·조회 기간이 덮는 날이면 근거 있음
    days = {(t + d).date() for t in times for d in (timedelta(0), KST)}
    if times:
        lo, hi = min(times).date(), max(times).date()
        days |= {lo + timedelta(i) for i in range((hi - lo).days + 1)}
    for m in _KO_DATE.finditer(text):
        try:
            d = date(year, int(m.group(1)), int(m.group(2)))
        except ValueError:
            d = None
        if d not in days and not (q_nums and float(m.group(2)) in q_nums):
            bad.append(m.group(0).replace(" ", ""))
    text = _KO_DATE.sub(" ", text)
    covered = {d.day for d in days}  # "16일 오후" 처럼 월 없이 쓴 날짜도 덮는 날이면 지운다(기간 '9일' 은 그대로 검사)
    text = _BARE_DAY.sub(lambda m: " " if int(m.group(1)) in covered else m.group(0), text)
    for m in _HM.finditer(text):  # "3시간 12분" → 192 분
        mins = int(m.group(1)) * 60 + int(m.group(2))
        if not (_close(mins, free) or _close(mins / 60, free)):
            bad.append(m.group(0))
    text = _HM.sub(" ", _MMSI.sub(" ", text))
    for m in _NUM_UNIT.finditer(text):
        v, unit = float(m.group(1)), m.group(2)
        if not any(_close(v * s, free) for s in _SCALES.get(unit, (1,))):
            bad.append(m.group(0).replace(" ", ""))
    return bad
