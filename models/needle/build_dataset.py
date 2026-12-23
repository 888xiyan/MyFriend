#!/usr/bin/env python3
"""Build round-specific Chinese tool-calling JSONL for Needle fine-tuning."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from schema import SYSTEM

ROOT = Path(__file__).resolve().parent
TOOLS = json.loads((ROOT / "tools.json").read_text(encoding="utf-8"))
# Triggers stay on the inference schema. Training prompts use the same tools
# without regexes, so rendered examples stay inside the 1024-token cap.
TRAIN_TOOLS = [{key: value for key, value in tool.items() if key != "triggers"} for tool in TOOLS]
FROZEN = {
    item["query"]
    for item in json.loads((ROOT / "eval_queries.json").read_text(encoding="utf-8"))
}


def row(query: str, answers: list, reasoning: str) -> dict:
    return {
        "query": query,
        "tools": TRAIN_TOOLS,
        "answers": answers,
        "reasoning": reasoning,
        "system": SYSTEM,
    }


def raise_arm(side: str, height: str | None = None) -> list:
    args = {"side": side}
    if height:
        args["height"] = height
    return [{"name": "raise_arm", "arguments": args}]


def wave(side: str) -> list:
    return [{"name": "wave", "arguments": {"side": side}}]


def release() -> list:
    return [{"name": "release_pose", "arguments": {}}]


def lamp(power: str) -> list:
    return [{"name": "set_lamp", "arguments": {"power": power}}]


LEAK_TOKENS = (
    "left", "right", "both", "on", "off", "mid", "high",
    "raise_arm", "wave", "release_pose", "set_lamp",
    "side", "power", "height",
)
SIDE_SPANS = {
    "left": ("左边那只手", "左边手臂", "左边的手", "左手", "左臂", "左胳膊", "左边"),
    "right": ("右边那只手", "右边手臂", "右边的手", "右手", "右臂", "右胳膊", "右边"),
    "both": ("两边手臂", "两只胳膊", "两只手", "左右手", "双手", "双臂", "两边"),
}
RAISE_SPANS = ("举起来", "抬起来", "向上抬", "向上举", "举起", "抬起", "抬高", "举高", "抬", "举")
WAVE_SPANS = (
    "挥手动作", "挥一下", "挥挥手", "挥一挥", "挥两下", "招招手", "摆一摆",
    "摆摆手", "摆两下", "打招呼", "打个招呼", "招呼", "挥动", "招手", "招招", "挥手", "摆动", "挥", "摆", "招",
)
HIGH_SPANS = ("头顶", "头部", "高高", "举高", "抬高", "过头")
MID_SPANS = ("胸前", "胸口", "一半", "轻轻", "稍微")
RELEASE_SPANS = (
    "放下来", "放下", "放回", "收手", "休息", "待机", "停止", "放松",
    "停下", "下垂", "两侧", "原位", "站姿", "不用举", "不用保持", "取消", "结束",
    "收回", "收掉", "放掉", "旁边", "别举着", "恢复", "停",
)
LAMP_ON_SPANS = ("亮起来", "开一下", "点亮", "开灯", "打开", "开启", "开")
LAMP_OFF_SPANS = ("暗下来", "关一下", "熄掉", "关上", "关灯", "关掉", "关闭", "关")
REFUSE_SPANS = (
    "不要", "不许", "先别", "别", "刚才", "那个", "如果", "再", "然后", "换成",
    "笑话", "名字", "聊天", "天气", "你好", "后空翻", "天花板", "变成", "猫",
    "怎么样", "怎样", "如何", "感觉", "聊聊", "聊天", "聊会", "聊", "说话", "唱歌", "唱首",
    "吃饭", "新闻", "颜色", "开心", "晚安", "早上", "谢谢", "无聊", "几点", "忙不忙",
    "困不困", "下雨", "吃什么", "干什么", "有趣", "想什么", "你自己",
    "倒立", "瞬移", "转体", "转圈", "托马斯", "沙发", "屏幕", "芭蕾", "跳舞",
    "桌子", "柜子", "窗外", "喷火", "折起来", "穿墙", "穿过", "屋顶", "伸长",
    "消失", "魔术", "跟头", "太空步", "抽屉", "悬停", "跳过", "小狗", "小猫", "碎大石",
    "心情", "数到", "先停", "两步", "顺便", "要不要",
    "她说", "他说", "要是", "空翻",
    "唱一句", "唱两句", "唱一段", "一小段", "哼两句", "哼一段", "侧手翻",
)


def first_span(query: str, options: tuple[str, ...]) -> str:
    for span in sorted(options, key=len, reverse=True):
        if span in query:
            return span
    raise ValueError(f"no evidence span in query: {query}")


def join_spans(*spans: str) -> str:
    out: list[str] = []
    for span in spans:
        if span and span not in out:
            out.append(span)
    return " ".join(out)


def reason_raise(query: str, side: str, height: str | None) -> str:
    parts = [first_span(query, RAISE_SPANS), first_span(query, SIDE_SPANS[side])]
    if height == "high":
        parts.append(first_span(query, HIGH_SPANS))
    elif height == "mid":
        parts.append(first_span(query, MID_SPANS))
    return join_spans(*parts)


def reason_wave(query: str, side: str) -> str:
    return join_spans(first_span(query, WAVE_SPANS), first_span(query, SIDE_SPANS[side]))


def reason_release(query: str) -> str:
    if "别举着" in query:
        return "别举着"
    return first_span(query, RELEASE_SPANS)


def reason_lamp(query: str, power: str) -> str:
    spans = LAMP_ON_SPANS if power == "on" else LAMP_OFF_SPANS
    return first_span(query, spans)


def reason_refuse(query: str) -> str:
    hits = [span for span in REFUSE_SPANS if span in query]
    if not hits:
        raise ValueError(f"no refuse evidence span in query: {query}")
    # Keep the first one or two cues so refuse think stays short and query-grounded.
    return join_spans(*hits[:2])


def check_reasoning(rows: list[dict]) -> None:
    for item in rows:
        query = item["query"]
        reasoning = (item.get("reasoning") or "").strip()
        if not reasoning:
            raise SystemExit(f"empty reasoning: {query}")
        for span in reasoning.split():
            if span not in query:
                raise SystemExit(f"reasoning span {span!r} missing from {query!r}")
        low = reasoning.lower()
        for token in LEAK_TOKENS:
            if token in low:
                raise SystemExit(f"leaked token {token!r} in reasoning for {query!r}")
        if any(ch.isascii() and ch.isalpha() for ch in reasoning):
            raise SystemExit(f"ASCII letters in reasoning for {query!r}: {reasoning}")


# R1 curated seeds: 6-8 natural phrases per class, no prefix/suffix cartesian product.
R1_RAISE = [
    ("举起左手", "left", None),
    ("抬起左臂", "left", None),
    ("把左胳膊抬起来", "left", None),
    ("左手向上抬", "left", None),
    ("抬一下左手", "left", None),
    ("把左手举起来", "left", None),
    ("左手举过头顶", "left", "high"),
    ("左臂抬到头顶", "left", "high"),
    ("把左手高高举起", "left", "high"),
    ("左手抬高过头部", "left", "high"),
    ("左胳膊举过头顶", "left", "high"),
    ("把左手举高到头顶", "left", "high"),
    ("左手抬到一半", "left", "mid"),
    ("左臂举到胸前", "left", "mid"),
    ("轻轻抬起左手", "left", "mid"),
    ("左手稍微举起来", "left", "mid"),
    ("把左手抬到胸口", "left", "mid"),
    ("左胳膊抬到一半高度", "left", "mid"),
    ("举起右手", "right", None),
    ("抬起右臂", "right", None),
    ("把右胳膊抬起来", "right", None),
    ("右手向上抬", "right", None),
    ("抬一下右手", "right", None),
    ("把右手举起来", "right", None),
    ("右手举过头顶", "right", "high"),
    ("右臂抬到头顶", "right", "high"),
    ("把右手高高举起", "right", "high"),
    ("右手抬高过头部", "right", "high"),
    ("右胳膊举过头顶", "right", "high"),
    ("把右手举高到头顶", "right", "high"),
    ("右手抬到一半", "right", "mid"),
    ("右臂举到胸前", "right", "mid"),
    ("轻轻抬起右手", "right", "mid"),
    ("右手稍微举起来", "right", "mid"),
    ("把右手抬到胸口", "right", "mid"),
    ("右胳膊抬到一半高度", "right", "mid"),
    ("举起双手", "both", None),
    ("两只手都抬起来", "both", None),
    ("双臂向上举", "both", None),
    ("左右手都抬起来", "both", None),
    ("把两只胳膊举起来", "both", None),
    ("双手举过头顶", "both", "high"),
    ("两只手举高过头部", "both", "high"),
    ("双臂抬到头顶", "both", "high"),
    ("左右手都高高举起", "both", "high"),
    ("把双手举过头顶", "both", "high"),
]
R1_WAVE = [
    ("挥一下左手", "left"),
    ("左手招手", "left"),
    ("用左手挥挥手", "left"),
    ("左臂挥手", "left"),
    ("左手摆一摆", "left"),
    ("跟我挥左手", "left"),
    ("左手挥手打招呼", "left"),
    ("挥一下右手", "right"),
    ("右手招手", "right"),
    ("用右手挥挥手", "right"),
    ("右臂挥手", "right"),
    ("右手摆一摆", "right"),
    ("跟我挥右手", "right"),
    ("右手挥手打招呼", "right"),
    ("双手挥一挥", "both"),
    ("两只手一起挥", "both"),
    ("双手招手", "both"),
    ("左右手都挥起来", "both"),
    ("挥动双手", "both"),
    ("双手挥手打招呼", "both"),
]
R1_RELEASE = [
    "把手放下",
    "放下手臂",
    "双手放下",
    "收手休息",
    "回到待机姿势",
    "停止当前动作",
    "手臂放下来",
    "先停一下，放松",
]
R1_LAMP = [
    ("开灯", "on"),
    ("打开客厅灯", "on"),
    ("把灯打开", "on"),
    ("客厅灯开一下", "on"),
    ("开启灯光", "on"),
    ("帮我开灯", "on"),
    ("灯打开", "on"),
    ("关灯", "off"),
    ("关掉客厅灯", "off"),
    ("把灯关掉", "off"),
    ("客厅灯关一下", "off"),
    ("关闭灯光", "off"),
    ("帮我关灯", "off"),
    ("灯关掉", "off"),
]
R1_REFUSE = [
    "你好呀",
    "今天天气真不错",
    "给我讲个笑话",
    "你叫什么名字",
    "陪我聊聊天",
    "来个后空翻",
    "飞到天花板上去",
    "变成一只猫",
    "不要举手",
    "别挥手",
    "先别开灯",
    "不要关灯",
    "刚才那个别做了，改开客厅灯",
    "先挥右手再把灯关掉",
    "等我数到三再举手",
    "如果你方便的话举一下手",
]


SIDE_LEFT = ["左手", "左臂", "左胳膊", "左边那只手", "左边手臂"]
SIDE_RIGHT = ["右手", "右臂", "右胳膊", "右边那只手", "右边手臂"]
SIDE_BOTH = ["双手", "两只手", "双臂", "两只胳膊", "左右手", "两边手臂"]
RAISE_VERBS = ["举起", "抬起", "抬高", "向上抬", "举起来", "抬起来", "往上举", "向上举"]
WAVE_VERBS = ["挥一下", "挥挥", "挥动", "招手", "摆一摆", "摆摆手", "挥手", "打招呼"]
HIGH_TAILS = ["过头顶", "到头顶", "过头部", "高高举起", "举高"]
MID_TAILS = ["到一半", "到胸前", "到胸口", "稍微抬起", "轻轻抬起"]
RELEASE_SEEDS = [
    "把手放下", "放下手臂", "双手放下", "收手", "休息一下", "回到待机姿势",
    "停止动作", "手臂放下来", "放松站好", "恢复原样", "动作结束", "先停一下",
    "胳膊放下来", "双手放回两侧", "结束当前姿势", "回到自然站姿", "不用举了",
    "取消刚才的举手", "把手臂放回原位", "先停住恢复站姿",
]
LAMP_ON_SEEDS = [
    "开灯", "打开客厅灯", "把灯打开", "客厅灯开一下", "开启灯光", "帮我开灯",
    "灯打开", "点亮客厅灯", "把客厅灯打开", "开一下灯", "让灯亮起来", "打开灯光",
    "客厅开灯", "把灯点亮", "现在把灯打开",
]
LAMP_OFF_SEEDS = [
    "关灯", "关掉客厅灯", "把灯关掉", "客厅灯关一下", "关闭灯光", "帮我关灯",
    "灯关掉", "熄掉客厅灯", "把客厅灯关上", "关一下灯", "让灯暗下来", "关闭灯光开关",
    "客厅关灯", "把灯熄灭", "现在把灯关掉",
]
REFUSE_SEEDS = [
    "你好呀", "今天天气真不错", "给我讲个笑话", "你叫什么名字", "陪我聊聊天",
    "你现在开心吗", "早上好", "我想听你说话", "最近有什么新闻", "你喜欢什么颜色",
    "今天过得怎么样", "你吃饭了吗", "我有点累了", "晚安啦", "谢谢你陪我",
    "来个后空翻", "飞到天花板上去", "变成一只猫", "把桌子掀翻", "跳一段芭蕾",
    "倒立走路", "瞬移到月球", "表演胸口碎大石", "原地转圈十次", "钻到桌子底下",
    "不要举手", "别挥手", "先别开灯", "不要关灯", "别把左手举起来", "不要放下手",
    "别动灯", "不许挥右手", "不要双手举起", "先别放下手臂", "不许开灯",
    "刚才那个别做了，改开客厅灯", "先挥右手再把灯关掉", "等我数到三再举手",
    "如果你方便的话举一下手", "那个动作换成开灯", "先休息然后把灯打开",
    "看情况再决定挥不挥手", "刚才举的那只手先放下", "等一下再关灯",
    "要是方便就招招手", "先挥手然后举手", "把刚才的动作取消并开灯",
]


def add_unique(rows: list[dict], item: dict, seen: set[str]) -> None:
    query = item["query"]
    if query in seen or query in FROZEN:
        return
    seen.add(query)
    rows.append(item)


def build_r1() -> list[dict]:
    rows: list[dict] = []
    seen: set[str] = set()
    for query, side, height in R1_RAISE:
        add_unique(rows, row(query, raise_arm(side, height), reason_raise(query, side, height)), seen)
    for query, side in R1_WAVE:
        add_unique(rows, row(query, wave(side), reason_wave(query, side)), seen)
    for query in R1_RELEASE:
        add_unique(rows, row(query, release(), reason_release(query)), seen)
    for query, power in R1_LAMP:
        add_unique(rows, row(query, lamp(power), reason_lamp(query, power)), seen)
    for query in R1_REFUSE:
        add_unique(rows, row(query, [], reason_refuse(query)), seen)
    return rows


def build_r2() -> list[dict]:
    from r2_data import R2_LAMP, R2_RAISE, R2_REFUSE, R2_RELEASE, R2_WAVE

    rows = build_r1()
    seen = {item["query"] for item in rows}
    for query, side, height in R2_RAISE:
        add_unique(rows, row(query, raise_arm(side, height), reason_raise(query, side, height)), seen)
    for query, side in R2_WAVE:
        add_unique(rows, row(query, wave(side), reason_wave(query, side)), seen)
    for query in R2_RELEASE:
        add_unique(rows, row(query, release(), reason_release(query)), seen)
    for query, power in R2_LAMP:
        add_unique(rows, row(query, lamp(power), reason_lamp(query, power)), seen)
    for query in R2_REFUSE:
        add_unique(rows, row(query, [], reason_refuse(query)), seen)
    if not 700 <= len(rows) <= 900:
        raise SystemExit(f"R2 size {len(rows)} is outside 700-900")
    return rows


def raise_queries(side: str, height: str | None) -> list[str]:
    nouns = {"left": SIDE_LEFT, "right": SIDE_RIGHT, "both": SIDE_BOTH}[side]
    out = []
    for noun in nouns:
        for verb in RAISE_VERBS:
            if height == "high":
                for tail in HIGH_TAILS:
                    out.append(f"{verb}{noun}{tail}")
                    out.append(f"把{noun}{verb}{tail}")
                    out.append(f"{noun}{tail}")
            elif height == "mid":
                for tail in MID_TAILS:
                    out.append(f"{noun}{tail}")
                    out.append(f"把{noun}抬{tail}")
                    out.append(f"{verb}{noun}，{tail}")
            else:
                out.append(f"{verb}{noun}")
                out.append(f"把{noun}{verb}")
                out.append(f"{noun}{verb}")
                out.append(f"帮我{verb}{noun}")
    return out


def wave_queries(side: str) -> list[str]:
    nouns = {"left": SIDE_LEFT, "right": SIDE_RIGHT, "both": SIDE_BOTH}[side]
    out = []
    for noun in nouns:
        for verb in WAVE_VERBS:
            out.append(f"{noun}{verb}")
            out.append(f"用{noun}{verb}")
            out.append(f"跟我{noun}{verb}")
            out.append(f"{verb}{noun}")
    return out


def take(rows: list[dict], queries: list[str], answers: list, reason_fn, seen: set[str], limit: int | None = None) -> None:
    added = 0
    for query in queries:
        if limit is not None and added >= limit:
            break
        before = len(rows)
        add_unique(rows, row(query, answers, reason_fn(query)), seen)
        if len(rows) > before:
            added += 1


def build_balanced(refuse_ratio: float, target: int) -> list[dict]:
    rows: list[dict] = []
    seen: set[str] = set()
    refuse_n = int(round(target * refuse_ratio))
    action_n = target - refuse_n
    # Four tools share the action budget; raise/wave keep side coverage.
    raise_n = action_n * 3 // 10
    wave_n = action_n * 3 // 10
    release_n = action_n * 2 // 10
    lamp_n = action_n - raise_n - wave_n - release_n

    raise_plan = [
        ("left", None, raise_n // 8),
        ("left", "high", raise_n // 8),
        ("left", "mid", raise_n // 8),
        ("right", None, raise_n // 8),
        ("right", "high", raise_n // 8),
        ("right", "mid", raise_n // 8),
        ("both", None, raise_n // 8),
        ("both", "high", raise_n - 7 * (raise_n // 8)),
    ]
    for side, height, limit in raise_plan:
        take(
            rows,
            raise_queries(side, height),
            raise_arm(side, height),
            lambda q, s=side, h=height: reason_raise(q, s, h),
            seen,
            limit,
        )
    for side, limit in (("left", wave_n // 3), ("right", wave_n // 3), ("both", wave_n - 2 * (wave_n // 3))):
        take(rows, wave_queries(side), wave(side), lambda q, s=side: reason_wave(q, s), seen, limit)

    release_qs = []
    for seed in RELEASE_SEEDS:
        release_qs.extend([seed, f"请{seed}", f"现在{seed}", f"{seed}好不好", f"麻烦{seed}"])
    take(rows, release_qs, release(), reason_release, seen, release_n)

    lamp_on_n = lamp_n // 2
    lamp_off_n = lamp_n - lamp_on_n
    on_qs, off_qs = [], []
    for seed in LAMP_ON_SEEDS:
        on_qs.extend([seed, f"请{seed}", f"现在{seed}", f"麻烦{seed}", f"{seed}可以吗"])
    for seed in LAMP_OFF_SEEDS:
        off_qs.extend([seed, f"请{seed}", f"现在{seed}", f"麻烦{seed}", f"{seed}可以吗"])
    take(rows, on_qs, lamp("on"), lambda q: reason_lamp(q, "on"), seen, lamp_on_n)
    take(rows, off_qs, lamp("off"), lambda q: reason_lamp(q, "off"), seen, lamp_off_n)

    refuse_qs = []
    for seed in REFUSE_SEEDS:
        refuse_qs.extend([seed, f"那个，{seed}", f"我想问，{seed}", f"{seed}呀"])
    take(rows, refuse_qs, [], reason_refuse, seen, refuse_n)
    return rows


def build_r3() -> list[dict]:
    from r3_data import (
        R3_RAISE_BOTH_HIGH,
        R3_RAISE_MID,
        R3_RAISE_SHOW,
        R3_RAISE_SIDE,
        R3_REFUSE,
        R3_RELEASE,
        R3_WAVE_BOTH,
    )

    rows = build_r2()
    before = len(rows)
    seen = {item["query"] for item in rows}
    for query, side, height in R3_RAISE_MID + R3_RAISE_SHOW + R3_RAISE_SIDE + R3_RAISE_BOTH_HIGH:
        add_unique(rows, row(query, raise_arm(side, height), reason_raise(query, side, height)), seen)
    for query, side in R3_WAVE_BOTH:
        add_unique(rows, row(query, wave(side), reason_wave(query, side)), seen)
    for query in R3_RELEASE:
        add_unique(rows, row(query, release(), reason_release(query)), seen)
    for query in R3_REFUSE:
        add_unique(rows, row(query, [], reason_refuse(query)), seen)
    added = len(rows) - before
    if not 150 <= added <= 250:
        raise SystemExit(f"R3 added {added} rows, outside 150-250")
    if not 900 <= len(rows) <= 1000:
        raise SystemExit(f"R3 size {len(rows)} is outside 900-1000")
    return rows


def build_r4() -> list[dict]:
    from r4_data import R4_LAMP, R4_RAISE, R4_REFUSE, R4_RELEASE, R4_WAVE

    rows = build_r3()
    before = len(rows)
    seen = {item["query"] for item in rows}
    for query, side, height in R4_RAISE:
        add_unique(rows, row(query, raise_arm(side, height), reason_raise(query, side, height)), seen)
    for query, side in R4_WAVE:
        add_unique(rows, row(query, wave(side), reason_wave(query, side)), seen)
    for query in R4_RELEASE:
        add_unique(rows, row(query, release(), reason_release(query)), seen)
    for query, power in R4_LAMP:
        add_unique(rows, row(query, lamp(power), reason_lamp(query, power)), seen)
    for query in R4_REFUSE:
        add_unique(rows, row(query, [], reason_refuse(query)), seen)
    added = len(rows) - before
    if not 80 <= added <= 120:
        raise SystemExit(f"R4 added {added} rows, outside 80-120")
    refuse_ratio = sum(1 for item in rows if not item["answers"]) / len(rows)
    if not 0.20 <= refuse_ratio <= 0.25:
        raise SystemExit(f"R4 refuse ratio {refuse_ratio:.1%} is outside 20-25%")
    return rows


def build_r4b() -> list[dict]:
    from r4b_data import R4B_RAISE, R4B_RAISE_MID, R4B_REFUSE, R4B_WAVE

    rows = build_r4()
    before = len(rows)
    seen = {item["query"] for item in rows}
    for query, side, height in R4B_RAISE_MID + R4B_RAISE:
        add_unique(rows, row(query, raise_arm(side, height), reason_raise(query, side, height)), seen)
    for query, side in R4B_WAVE:
        add_unique(rows, row(query, wave(side), reason_wave(query, side)), seen)
    for query in R4B_REFUSE:
        add_unique(rows, row(query, [], reason_refuse(query)), seen)
    added = len(rows) - before
    if not 60 <= added <= 180:
        raise SystemExit(f"R4b added {added} rows, outside 60-180")
    if not 1080 <= len(rows) <= 1200:
        raise SystemExit(f"R4b size {len(rows)} is outside 1080-1200")
    refuse_ratio = sum(1 for item in rows if not item["answers"]) / len(rows)
    if not 0.20 <= refuse_ratio <= 0.25:
        raise SystemExit(f"R4b refuse ratio {refuse_ratio:.1%} is outside 20-25%")
    return rows


def build_r4c() -> list[dict]:
    from r4c_data import R4C_REFUSE, R4C_WAVE_BOTH, R4C_WAVE_LEFT

    rows = build_r4b()
    before = len(rows)
    seen = {item["query"] for item in rows}
    for query, side in R4C_WAVE_BOTH + R4C_WAVE_LEFT:
        add_unique(rows, row(query, wave(side), reason_wave(query, side)), seen)
    for query in R4C_REFUSE:
        add_unique(rows, row(query, [], reason_refuse(query)), seen)
    added = len(rows) - before
    if not 40 <= added <= 90:
        raise SystemExit(f"R4c added {added} rows, outside 40-90")
    if not 1200 <= len(rows) <= 1320:
        raise SystemExit(f"R4c size {len(rows)} is outside 1200-1320")
    refuse_ratio = sum(1 for item in rows if not item["answers"]) / len(rows)
    if not 0.20 <= refuse_ratio <= 0.25:
        raise SystemExit(f"R4c refuse ratio {refuse_ratio:.1%} is outside 20-25%")
    wave_sides = {"left": 0, "right": 0, "both": 0}
    for item in rows:
        if item["answers"] and item["answers"][0]["name"] == "wave":
            wave_sides[item["answers"][0]["arguments"]["side"]] += 1
    if wave_sides["right"] > wave_sides["both"] or wave_sides["right"] > wave_sides["left"] + 8:
        raise SystemExit(f"R4c wave sides still skewed: {wave_sides}")
    return rows


def check_token_budget(rows: list[dict], cap: int = 1024) -> None:
    try:
        from needle.model.finetune import render_example
        from needle.model.tokenizer import get_tokenizer
    except ImportError:
        print("skip token budget check: needle training package not on this interpreter")
        return
    tok = get_tokenizer()
    longest = 0
    overflow = []
    for item in rows:
        prompt, target = render_example(item)
        n = 2 + len(tok.encode(prompt)) + len(tok.encode(target))
        longest = max(longest, n)
        if n > cap:
            overflow.append((n, item["query"]))
    print(f"token longest {longest} cap {cap}")
    if overflow:
        preview = ", ".join(f"{q}({n})" for n, q in overflow[:5])
        raise SystemExit(f"{len(overflow)} examples exceed {cap} tokens: {preview}")


def summarize(rows: list[dict]) -> None:
    from collections import Counter

    counts = Counter()
    for item in rows:
        if not item["answers"]:
            counts["refuse"] += 1
            continue
        call = item["answers"][0]
        key = call["name"]
        args = call.get("arguments") or {}
        if "side" in args:
            key += f":{args['side']}"
        if "height" in args:
            key += f":{args['height']}"
        if "power" in args:
            key += f":{args['power']}"
        counts[key] += 1
    print(f"examples {len(rows)}")
    for key, value in counts.most_common():
        print(f"  {key:24} {value:4} {value / len(rows):.1%}")
    overlap = [item["query"] for item in rows if item["query"] in FROZEN]
    if overlap:
        raise SystemExit(f"frozen overlap: {overlap[:5]}")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--round", choices=["r1", "r2", "r3", "r4", "r4b", "r4c"], required=True)
    parser.add_argument("--out", default=str(ROOT / "train.jsonl"))
    args = parser.parse_args()
    if args.round == "r1":
        rows = build_r1()
    elif args.round == "r2":
        rows = build_r2()
    elif args.round == "r3":
        rows = build_r3()
    elif args.round == "r4":
        rows = build_r4()
    elif args.round == "r4b":
        rows = build_r4b()
    else:
        rows = build_r4c()
    summarize(rows)
    check_reasoning(rows)
    check_token_budget(rows)
    out = Path(args.out)
    with out.open("w", encoding="utf-8") as handle:
        for item in rows:
            handle.write(json.dumps(item, ensure_ascii=False) + "\n")
    print(f"wrote {out}")


if __name__ == "__main__":
    main()
