# MariTower — 로고 가이드 (요약판)

![MariTower 가로형](png/maritower-horizontal-light.png)

## 1. 로고

- **아이디어**: 수면선에서 갈린 지구가 두 반쪽으로 서로 비켜 지나간다. 두 배가 좌현 대 좌현으로 스쳐 가듯이(port to port). 같은 수면선이 이름 MARITOWER도 관통한다.
- **구성**: 심볼 *Port to Port* + 워드마크 *Waterline*. 브랜드의 그래픽 요소는 **수면선 하나**뿐이다.
- **버전**

| 버전 | 쓰는 곳 | 파일 |
|---|---|---|
| 가로형 (기본) | 헤더, 문서, 슬라이드 | `masters/maritower-horizontal-{light,dark}.svg` |
| 가로형 작은 크기 | 높이 48px 미만 | `masters/maritower-horizontal-small-{light,dark}.svg` |
| 세로형 | 표지, 배지, 정사각 공간 | `masters/maritower-stacked-{light,dark}.svg` |
| 심볼 | 아바타, 앱 아이콘 | `masters/maritower-symbol-{light,dark}.svg` |
| 심볼 작은 크기 | 24px 미만, 파비콘 | `masters/maritower-symbol-small-{light,dark}.svg` |
| 워드마크 | 심볼이 이미 보이는 자리 | `masters/maritower-wordmark-{light,dark}.svg` |
| 한 색 | 인쇄, 사진 위, 각인 | `masters/maritower-{symbol,horizontal}-{navy,black,white}.svg` |

`light`는 밝은 배경용, `dark`는 앱의 남색 UI처럼 어두운 배경용이다.

## 2. 여백

심볼 지름의 **1/4**(이하 x)을 로고 사방에 비워 둔다. 로고 크기에 비례하므로 고정 px로 정하지 않는다.

## 3. 최소 크기

| 버전 | 화면 | 인쇄 |
|---|---|---|
| 가로형 (수면선 컷) | 높이 48px 이상 | 폭 30mm 이상 |
| 가로형 작은 크기 | 높이 48px 미만 | 폭 30mm 미만 |
| 심볼 | 24px 이상 | 8mm 이상 |
| 심볼 작은 크기 | 16–23px (파비콘) | 8mm 미만 |

작은 크기 버전은 워드마크의 수면선 컷을 빼고, 심볼의 틈을 넓히고 물결을 하나로 줄였다. 작게 줄였을 때 컷이 1–2px로 깨져 보이는 것을 막기 위해서다.

## 4. 색 — Tonal blue

밝은 하늘 위에 깊은 바다. 앱 UI의 파랑(`--primary #2f6fed`)과 같은 계열이다.

| 이름 | HEX | RGB | CMYK (근사) | 쓰임 |
|---|---|---|---|---|
| Sky | `#4f86f7` | 79 134 247 | 68 46 0 3 | 밝은 배경의 심볼 윗반 |
| Sea / Navy | `#1e3a8a` | 30 58 138 | 78 58 0 46 | 밝은 배경의 심볼 아랫반·워드마크, 한 색 버전, 앱 아이콘 바탕 |
| Night Sky | `#9dbcff` | 157 188 255 | 38 26 0 0 | 어두운 배경의 심볼 윗반 |
| Signal Blue | `#2f6fed` | 47 111 237 | 80 53 0 7 | 어두운 배경의 심볼 아랫반 (= 앱 `--primary`) |
| Mist | `#eef3ff` | 238 243 255 | 7 5 0 0 | 어두운 배경의 워드마크 |

Pantone 번호는 아직 정하지 않았다. 인쇄할 일이 생기면 실물 색표로 맞춘다.

**대비 (WCAG, 그래픽 최소 3:1)**

| 조합 | 대비 |
|---|---|
| Sky on 흰색 | 3.45:1 |
| Navy on 흰색 | 10.36:1 |
| Night Sky on 앱 배경 `#0a0e16` | 10.18:1 |
| Signal Blue on 앱 배경 `#0a0e16` | 4.25:1 |
| Signal Blue on 유리 크롬 `#141a26` | 3.83:1 |
| Mist on 앱 배경 `#0a0e16` | 17.38:1 |

**허용 조합**: light 버전 + 흰색/밝은 회색 배경 · dark 버전 + 앱 배경(`#0a0e16`, `#141a26`) · 흰색 한 색 + Navy 바탕이나 어두운 사진 · Navy 한 색 + 흰 바탕 · 검정 한 색 + 흑백 인쇄.

**경보색 금지**: 앱에서 금색·주황·빨강은 경보 단계(주의·경고·위험)에 쓴다. 로고를 이 색으로 칠하면 헤더가 경보처럼 보이므로 쓰지 않는다.

## 5. 서체

- 워드마크: **Noto Sans Bold**를 아웃라인으로 바꾼 뒤 수면선을 잘라냈다. SIL Open Font License 1.1이라 로고에 써도 된다. **글자를 타이핑해서 워드마크를 다시 만들지 말 것.**
- 앱 UI 본문: 지금처럼 Pretendard Variable.

## 6. 하지 말 것

- light 버전을 어두운 배경에 쓰기. Navy가 앱 배경 위에서 1.86:1이라 묻힌다.
- 두 반쪽의 어긋남을 바꾸거나, 로고를 회전·늘이기·찌그러뜨리기.
- 두 반쪽을 파랑 계열이 아닌 두 색으로 칠하기. 빨강/파랑 같은 대비색이면 유명 음료 브랜드의 지구본처럼 보인다.
- 최소 크기보다 작은 데에 수면선 컷 버전 쓰기.
- 그림자, 외곽선, 그라데이션, 효과 넣기.
- 가로형·세로형의 요소 간격이나 크기 비율 바꾸기.

## 7. 웹 적용

앱에 쓰는 파비콘·앱 아이콘은 이미 `static/`(`favicon.ico`·`favicon.svg`·`brand/`)에 들어 있다. `<head>` 연결은 `static/index.html` 참고.

파비콘은 light 팔레트의 작은 크기 심볼이다. 브라우저 탭은 대부분 밝기 때문이다. 앱 아이콘은 Navy 바탕에 흰 심볼이다.

## 8. 파일

```
masters/   최종 SVG (곡선 그대로, 아웃라인, <title> 포함) — 원본
png/       README 미리보기용 가로형 한 장
source/    kit.py — masters를 다시 만드는 스크립트
```

PNG 변형·교정지·발표 보드는 저장소에 두지 않는다(masters 에서 다시 뽑는다).

다시 만들기:

```bash
uv run --no-project --with skia-pathops --with fonttools python source/kit.py masters
```

수면선 높이·진폭·주기(`WL_Y`, `AMP`, `PER`), 어긋남(`slide=12`), 틈(`gap=18`), 색(`PAL`)이 모두 `kit.py` 맨 위에 있다.

## 9. 남은 일

- **상표 조사 안 함.** 이름 MariTower와 이 로고를 특허청(KIPRIS)·해외 DB에서 확인해야 한다. 바꾸기 전 이름 "Maritime Sentry"는 Vantor(구 Maxar)의 실제 해양 감시 제품명과 겹쳐서 개명했다.
- Pantone·인쇄 색 교정.
- 앱에 적용: 헤더 브랜드 마크, 파비콘, `<title>`, 문서·README의 이름.
