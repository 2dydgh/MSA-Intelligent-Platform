<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/brand/maritower/masters/maritower-horizontal-dark.svg">
  <img alt="MariTower" src="docs/brand/maritower/masters/maritower-horizontal-light.svg" width="360">
</picture>

**실데이터 위에서 근거를 대고 답하는 해양 상황 분석 도구**

실시간 AIS 선박·위성 궤도·항공기·위성 영상을 3D 글로브 하나에 모으고,
그 데이터를 직접 조회하는 분석 에이전트가 질문에 답한다. 답의 선박 번호·시각·수치는 실제 조회 결과와 대조된다.

![FastAPI](https://img.shields.io/badge/FastAPI-Backend-009688?style=flat-square&logo=fastapi&logoColor=white)
![Python](https://img.shields.io/badge/Python-3.12-3776AB?style=flat-square&logo=python&logoColor=white)
![PostGIS](https://img.shields.io/badge/PostgreSQL-PostGIS-4169E1?style=flat-square&logo=postgresql&logoColor=white)
![CesiumJS](https://img.shields.io/badge/CesiumJS-3D_Globe-6cadde?style=flat-square)
![LLM](https://img.shields.io/badge/LLM-Tool--calling_Agent-6f42c1?style=flat-square)

</div>

![MariTower 라이브 화면](static/demos/main.png)

## 1. 분석 에이전트 — 지어내지 않게 만들고, 숫자로 쟀다

"지난주 부산 앞바다에서 AIS 를 끄고 움직인 배 있어?" 같은 질문에, LLM 이 도구를 골라 이어 부르며 실제 데이터로 답한다(`backend/analyst/`).

```
질문 ─▶ LLM ─▶ 도구 호출 ─▶ 결과 ─▶ (반복, 최대 10단계·20호출·120초) ─▶ 답 초안
                                                                     │
                                         근거 검사: 답의 MMSI·시각·수치가 도구 결과에 있는가
                                                                     │
                                  있음 → 답 + 근거 표시 │ 없음 → 도구 루프로 되돌림 → 그래도 없으면 답 보류
```

- **도구 14개:** 지명→좌표, 해역 만들기, 실시간 선박 검색·상세, 충돌 위험(충돌 탭과 같은 데이터), 과거 항적, AIS 끊김, 해상 조우, 배회, 신원 검사(MMSI 국가 코드·IMO 검증 숫자·불가능 이동), 위성 통과, Sentinel-2 영상, 지도 이동, 확인 수색 요청 카드
- **의심은 지표로만:** 조우·배회는 "환적 의심 지표"로 보여 줄 뿐 판정하지 않는다. 사람에게 영향을 주는 행동(수색 요청)은 사용자가 눌러야 나간다.
- **화면 맥락:** 글로브에서 고른 배, 열린 화면(횡요·항로)을 매 질문에 함께 넘겨 "이 배"를 알아듣는다.
- **근거를 지도에:** 끊김(점선)·조우·배회·항적 결과를 3D 지도에 그린다. 답의 근거 칩을 누르면 그 근거만 강조된다.
- **감시 재생(사람이 판단):** 레일의 "감시"에서 6월 이력을 재생하면, AI 가 끊김·조우·배회 후보를 먼저 조사해 보고 카드를 올린다. 사람이 확인/기각하고, 사건 단위 정밀도(확인 ÷ 판단)가 쌓인다(`var/watch/decisions.sqlite3`).
  열린 보고는 5건까지 — 차거나 AI 가 조사하는 동안엔 재생 시계가 멈춘다. 재생 중 조사와 "더 조사" 챗은 재생 시각 이후 기록·실시간 도구를 쓰지 못한다. 재생 상태는 패널과 챗에 늘 표시된다.

### 평가 (질문 35개 × 3회, LLM 심판 없이 규칙으로 판정)

| 설정 | 성공률 | 근거 없는 MMSI 가 든 답 | 시간 중앙값 |
|---|---|---|---|
| 분석 에이전트 + Qwen3.6-27B | **99%** | 0% | 15.1 s |
| 분석 에이전트 + qwen3.5:9b | **94%** | 0% | 8.0 s |
| 기존 어시스턴트 (같은 9B) | 32% | 측정 안 됨 | 10.6 s |

- 기존 대비 차이의 대부분은 **이력 조회 도구를 새로 넣은 효과**다. 둘 다 답할 수 있는 질문만 보면 46% vs 100%.
- 1차 평가에서 27B 가 도구 없이 MMSI 를 지어낸 것을 찾아 근거 검사·보류를 넣었다.
- **한계도 공개한다:** 질문을 개발자가 썼고, 1차 결과를 본 뒤 판정을 넓혔다(+6–8%p), 숫자 대조는 약하다.
  방법·차수별 결과·한계 전체는 [평가 문서](docs/analyst/eval-2026-12.md), 다시 돌리기는 `python -m eval.analyst.run`.

## 2. 데이터

- **실시간:** AisStream.io 전 세계 약 3만 척. 멀티 MB 페이로드 가공을 이벤트 루프 밖(`asyncio.to_thread`)으로 빼서 API·WebSocket 이 굶지 않게 했다.
- **이력:** PostGIS `trajectories` 약 7,900만 점(추정치). 기록이 있는 날과 빈 날을 도구가 구분해 "기록 없음"을 "사건 없음"으로 답하지 않는다.
- **데이터를 보고 판단을 고친 예:** 부산 앞 AIS 끊김(30분+)의 83% 는 끊긴 사이 0.5 km 도 움직이지 않은 정박 중 수신 공백이었다. 이를 따로 세서 끊김 사건을 1,576 → 247 건으로 바로잡았다([데이터 메모](docs/analyst/data-notes.md)).
- **데이터 플랫폼(로컬):** AIS 원문 보관·정제·품질 기록·데이터셋 API·내보내기/복원([문서](docs/data-platform/README.md)).

## 3. 통합 화면

| 화면 | 내용 |
|---|---|
| 라이브 글로브 | CesiumJS 3D / Leaflet 2D, 선박·항공기(OpenSky, 군용 ICAO 블록 분류)·위성(SGP4) 중첩 |
| 충돌 위험 | 공간 그리드 → 3단계 전처리(접근·투영선 수렴·베어링) → 육지 차폐(GSHHG) → TCPA/DCPA, XGBoost 등급(별도 서비스 `da10-service`) |
| 해역 위험도 | 사고·충돌·혼잡 점수 헥스 그리드, 드래그 영역 집계 |
| 횡요 시뮬레이터 | Three.js 선종별 모델, 기상(풍속·파고·파주기) 반영 횡요·종요 (기준은 잠정) |
| 관습 항로 | Searoute 기반 항구 간 항로, 크기 등급 A–E, 항해 애니메이션 |

<details>
<summary><b>충돌 판정 상세</b></summary>

1. **Range rate:** 거리가 줄어드는 쌍만 통과
2. **COG 투영선 수렴:** 교차점이 양쪽 전방(crossing/head-on) 또는 평행(overtaking)인 경우만
3. **베어링:** head-on/crossing 은 서로를 향해야(90° 이내), overtaking 은 한 척만 향하면 통과

Class A/B 조합별 임계값(DCPA 위험/경고, TCPA 상한): A-A 0.5/1.0 nm·20분, A-B 0.3/0.7 nm·15분, B-B 0.2/0.5 nm·10분.
육지로 가로막힌 쌍은 GSHHG 해안선으로 제외. XGBoost 모델은 14개 피처로 0–3 등급을 낸다.

</details>

## 구조

```
데이터 소스                      백엔드 (FastAPI · Python 3.12)              프론트엔드
AisStream.io (AIS) ──WS──▶  routers · services                      ◀─WS─▶ CesiumJS · Leaflet · Three.js
TLE/SGP4 · OpenSky ──────▶  analyst/  분석 에이전트(도구·근거 검사)
Sentinel-2 · GSHHG ──────▶  ais_stream · collision_analyzer · hazard
Searoute · 기상 API ─────▶  history_writer · data_platform
                                   │
            PostGIS(이력) · da10-service(XGBoost) · LLM(OpenAI 호환) · Prometheus/Grafana/Redis
```

## 시작하기

사전 요구: [uv](https://docs.astral.sh/uv/), PostgreSQL + PostGIS, AisStream.io API 키, (에이전트용) OpenAI 호환 LLM 서버.

```bash
cp .env.example .env   # 값 채우기
uv sync
uv run uvicorn backend.main:app --host 0.0.0.0 --port 12081
```

주요 환경 변수(`.env.example` 참고):

| 변수 | 뜻 |
|---|---|
| `DB_USER` `DB_PASSWORD` `DB_NAME` `DB_HOST` `DB_PORT` | PostGIS |
| `AIS_API_KEY` | AisStream.io |
| `ASSISTANT` | `analyst`(분석 에이전트, 기본) · `legacy`(기존 Ollama 어시스턴트, 비교용 — `OLLAMA_BASE_URL` `OLLAMA_MODEL`) |
| `ANALYST_LLM_URL` `ANALYST_LLM_MODEL` | 에이전트가 쓸 OpenAI 호환 LLM 주소·모델 |

모니터링 포함 전체 스택: `docker compose -f docker-compose.yml -f docker-compose.monitoring.yml up -d`
(App `:12081` · Prometheus `:9090` · Grafana `:3001` · Redis `:6379`)

테스트: `uv run pytest tests/` · `node --test tests/js/*.test.mjs`

## 보안

API 키·DB 자격·사내 서버 주소는 `.env` 에만 둔다(커밋 금지). 평가에 쓴 개별 MMSI 결과(`var/eval/`)도 저장소에 넣지 않는다.
