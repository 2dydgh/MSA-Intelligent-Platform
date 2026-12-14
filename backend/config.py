import os

from dotenv import load_dotenv

load_dotenv()

# Database
DB_USER = os.getenv("DB_USER", "db_user")
DB_PASSWORD = os.getenv("DB_PASSWORD", "db_password")
DB_HOST = os.getenv("DB_HOST", "127.0.0.1")
DB_PORT = os.getenv("DB_PORT", "5432")
DB_NAME = os.getenv("DB_NAME", "osint_4d")

# AIS
AIS_API_KEY = os.getenv("AIS_API_KEY", "")
# 구독 범위 "minLat,minLng,maxLat,maxLng". 기본값은 한국/동아시아 근해
# (동중국해·황해·일본 인근) — 전세계로 받으면 2~3만 척이 몰려 저사양 서버가 못 버틴다.
# 전세계로 받으려면 "-90,-180,90,180"으로 오버라이드.
# `or` 로 받는다: .env.example 을 복사하면 `AIS_BOUNDING_BOX=` 가 빈 문자열로 들어오는데,
# getenv 의 기본값은 "변수 없음" 에만 적용돼 빈 값이 그대로 프록시로 가고, 프록시는 빈 값을
# 전세계(-90,-180,90,180)로 해석한다 — 위 경고의 2~3만 척 상태가 된다.
# aisstream.io 는 2026-12-31 종료 — OPENWATERS_TOKEN 이 있으면 Open Waters AIS(aisstream 호환 /v0/stream)로 받는다.
# 무료 개인 토큰은 연결 2 개·연결당 400 평방도라 범위를 ';' 로 나눈 상자마다 따로 연결한다.
OPENWATERS_TOKEN = os.getenv("OPENWATERS_TOKEN", "")
if OPENWATERS_TOKEN:
    AIS_KEY, AIS_WS_URL = OPENWATERS_TOKEN, "wss://ais.openwaters.io/v0/stream"
    # A: 한국·일본·상하이·대만해협(18°×22.2°)  B: 싱가포르·말라카·남중국해 남부(20°×20°)
    AIS_BOUNDING_BOX = os.getenv("AIS_BOUNDING_BOX") or "23,118,41,140.2;-5,95,15,115"
else:
    AIS_KEY, AIS_WS_URL = AIS_API_KEY, "wss://stream.aisstream.io/v0/stream"
    AIS_BOUNDING_BOX = (
        os.getenv("AIS_BOUNDING_BOX") or "-5,95,45,145"
    )  # 동아시아+동남아(실시간 감시 해역 — 싱가포르 해협까지)
# 개발 중 aisstream 연결을 끄는 플래그. 라이브 키가 rate-limit/throttle 됐을 때
# 쿨다운을 방해하지 않으려고 프록시 자체를 안 띄운다. 끄면 DB fallback 으로 degrade.
AIS_DISABLED = os.getenv("DISABLE_AIS", "False").lower() in ("1", "true")

# OpenSky Network (optional credentials for higher rate limits)
OPENSKY_USERNAME = os.getenv("OPENSKY_USERNAME", "")
OPENSKY_PASSWORD = os.getenv("OPENSKY_PASSWORD", "")

# App
PORT = int(os.getenv("PORT", "8001"))
DEBUG = os.getenv("DEBUG", "False").lower() == "true"
# Dev only: send Cache-Control: no-store on static assets so a plain refresh always
# fetches the latest CSS/JS (no manual ?v= cache-busting). Keep OFF in production.
DEV_NO_CACHE = os.getenv("DEV_NO_CACHE", "false").lower() in ("1", "true")

# Phase 1
REDIS_URL = os.getenv("REDIS_URL", "redis://localhost:6379")
METRICS_ENABLED = os.getenv("METRICS_ENABLED", "true").lower() == "true"

# Local durable staging for the cloud data platform (opt-in).
DATA_PLATFORM_ENABLED = os.getenv("DATA_PLATFORM_ENABLED", "false").lower() in ("1", "true")
DATA_PLATFORM_DB = os.getenv("DATA_PLATFORM_DB", "var/data-platform/journal.sqlite3")

# UniTower(무인체 수색) 게이트웨이 — AI 채팅의 "UniTower 수색 요청" 카드가 단서를 보낸다
UNITOWER_URL = os.getenv("UNITOWER_URL", "http://127.0.0.1:12083")

# 서버 기동 때 실시간 감시(backend/analyst/live_watch.py)를 켤지 — LLM 을 계속 쓰므로 기본 꺼짐
WATCH_LIVE_AUTOSTART = os.getenv("WATCH_LIVE_AUTOSTART", "false").lower() in ("1", "true")
# 부산 VTS 충돌 위험 감시 — 기본값은 6주 채점(5/7–6/19, 기록 107h, 경보는 마지막 보고 위치) 결과: 정원 45건/시간(사용자 결정 2026-12-14) 안에서 탐지율 최고(38%, 선행 5분, 38.9건/시간)
VTS_BUDGET = int(os.getenv("VTS_BUDGET", "45"))  # 지난 60분 펼친 카드 상한(위험 등급은 예외)
VTS_RULE_K = float(os.getenv("VTS_RULE_K", "0.4"))  # DCPA 기준 배율
VTS_RULE_TCPA = float(os.getenv("VTS_RULE_TCPA", "10"))  # TCPA 상한(분)
