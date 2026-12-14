"""충돌 경보 조사 — 에이전트에 줄 질문(규칙 사실 + 판정 줄 필수)과 답에서 판정 읽기. 판정 줄이 없으면 '모름'(안전 쪽: 접지 않는다)."""

import re

VERDICTS = ("위험", "정상 작업", "모름")
_LINE = re.compile(r"판정\s*[:：]\s*(위험|정상\s*작업|모름)\s*(?:\*\*)?\s*$", re.MULTILINE)


def collision_question(risk: dict, area: str = "부산") -> str:
    a, b = risk["ship_a"], risk["ship_b"]
    ship = lambda s: (
        f"MMSI {s['mmsi']}({s.get('name') or '이름 없음'}, {s.get('type') or '선종 모름'}, {s['sog']:.1f}노트, 침로 {s['cog']:.0f}°)"
    )
    return (
        f"{area} 관제 해역 충돌 경보를 조사해 주세요.\n"
        f"이미 계산된 사실: {ship(a)} 와 {ship(b)}. 최근접 거리(DCPA) {risk['dcpa_nm']:.2f}해리, "
        f"{risk['tcpa_min']:.1f}분 뒤(TCPA), 지금 거리 {risk['current_dist_nm']:.2f}해리, 조우 유형 {risk['encounter']}, 규칙 등급 {risk['severity']}.\n"
        "먼저 pair_context 로 두 배의 선종·회피 기동·거리 추이·정박지 여부를 보고, 필요하면 hazards_near·ports_near·weather_at 을 쓰세요.\n"
        "예인선이 큰 배를 돕는 작업, 정박지 안 저속 이동, 이미 피하는 중(거리 늘어남)이면 정상 작업일 수 있습니다. 근거가 모자라면 모름.\n"
        "답의 첫 줄은 반드시 다음 셋 중 하나만 쓰세요: '판정: 위험' / '판정: 정상 작업' / '판정: 모름'. 그 아래에 근거를 짧게."
    )


def parse_verdict(text: str) -> str:
    m = _LINE.search(text or "")
    if not m:
        return "모름"
    v = re.sub(r"\s+", " ", m.group(1))
    return "정상 작업" if v.replace(" ", "") == "정상작업" else v
