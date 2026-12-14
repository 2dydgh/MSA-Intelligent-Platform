"""화면 조작 도구 — 예전 채팅 엔진(services/llm_tools)의 처리 함수와 스키마를 그대로 다시 등록한다(로직 복사 없음).

결과의 action 은 ctx.actions 로 → 브라우저 chat.js ACTION_HANDLERS 가 실행. 모델에겐 짧은 확인만 돌려준다.
횡요각 화면이 필요한 도구는 화면 상태(ctx.screen)와 이번 차례에 앞서 낸 open_roll_viewer 로 서버가 먼저 판정한다.
"""

import asyncio

from backend.services import llm_tools

from .tools import ToolError, tool

SCREEN_TOOLS = (
    "open_roll_viewer",
    "set_roll_scenario",
    "set_turn_scenario",
    "set_roll_camera",
    "trigger_capsize",
    "return_to_globe",
    "open_route_screen",
    "plan_route",
    "set_route_size_class",
    "set_route_playback",
    "toggle_hazard_zones",
    "filter_ships",
    "get_hazard_summary",
)
NEEDS_ROLL = ("set_roll_scenario", "set_turn_scenario", "set_roll_camera", "trigger_capsize")
READ = ("get_hazard_summary",)


def _register(name: str, handler, schema: dict):
    p = schema["function"]["parameters"]

    async def run(ctx, **args):
        opened = None
        if (
            name in NEEDS_ROLL
            and not ctx.screen.get("roll_viewer")
            and not any(a.get("action") == "open_roll_viewer" for a in ctx.actions)
        ):
            # 닫혀 있으면 열 배가 분명할 때(지도에서 고른 배 → 직전 횡요각 배) 서버가 먼저 연다 — 모델에 맡기면 '열어 드릴까요?' 로 멈추기도 했다
            ship = ctx.screen.get("selected_ship") or ctx.screen.get("last_roll_ship")
            if not ship:
                raise ToolError("횡요각 화면이 닫혀 있고 대상 배를 모름 — 사용자에게 어느 배인지 묻는다(MMSI·선명)")
            o = await asyncio.to_thread(_REG["open_roll_viewer"]["handler"], {"mmsi": ship["mmsi"]}, await ctx.live())
            if "error" in o:
                raise ToolError(o["error"])
            ctx.actions.append(o)
            opened = o.get("label") or "횡요각 화면 열기"
        if name == "open_roll_viewer":
            r = await asyncio.to_thread(handler, args, await ctx.live())
        else:
            r = await asyncio.to_thread(handler, args)
        if "error" in r:
            raise ToolError(r["error"])
        if "action" not in r:
            return r
        ctx.actions.append(r)
        done = {"done": r.get("label") or r["action"]}
        return {"opened_first": opened, **done} if opened else done

    tool(
        name,
        schema["function"]["description"],
        p["properties"],
        p["required"],
        kind="read" if name in READ else "ui",
        screen=name not in READ,
    )(run)


_REG = {r["name"]: r for r in llm_tools._REGISTRY}
for _n in SCREEN_TOOLS:
    _register(_n, _REG[_n]["handler"], _REG[_n]["schema"])
