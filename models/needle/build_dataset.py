#!/usr/bin/env python3
"""Build a local Chinese tool-calling dataset for MyFriend Needle fine-tuning."""

from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent
TOOLS = json.loads((ROOT / "tools.json").read_text(encoding="utf-8"))


def row(query: str, answers: list, reasoning: str = "") -> dict:
    item = {"query": query, "tools": TOOLS, "answers": answers}
    if reasoning:
        item["reasoning"] = reasoning
    return item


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


RAISE_LEFT = [
    "把左手举过头顶", "举起左手", "左手举高", "抬起左臂", "把左胳膊举起来",
    "左手举过头部", "请举起你的左手", "左臂向上举", "把左手抬高一点到头顶",
    "举高左手", "左手往上举", "抬左手", "把左手举起来给我看", "左臂举过头顶",
    "麻烦举一下左手", "左手抬过头顶", "举起你的左臂", "把左手高高举起",
]
RAISE_RIGHT = [
    "举起右手", "把右手举过头顶", "右手举高", "抬起右臂", "把右胳膊举起来",
    "右手举过头部", "请举起你的右手", "右臂向上举", "举高右手", "右手往上举",
    "抬右手", "把右手举起来", "右臂举过头顶", "麻烦举一下右手", "右手抬过头顶",
    "举起你的右臂", "把右手高高举起", "抬起右手到头顶",
]
RAISE_BOTH = [
    "双手举高", "把双手举过头顶", "两只手都举起来", "举起双手", "双手向上举",
    "左右手都举过头顶", "把两只胳膊抬起来", "双手抬高", "举起两只手",
    "双手举过头部", "两臂都举起来", "请把双手举高",
]
RAISE_LEFT_MID = [
    "左手稍微举起来", "左手抬到一半", "左手举到胸前", "轻轻抬起左手",
]
RAISE_RIGHT_MID = [
    "右手稍微举起来", "右手抬到一半", "右手举到胸前", "轻轻抬起右手",
]

WAVE_LEFT = [
    "左手挥挥", "挥一下左手", "左手打招呼", "左臂挥手", "用左手挥挥手",
    "左手招手", "挥动左手", "左手摆一摆", "请挥左手", "左手挥两下",
    "跟我挥一下左手", "左手挥手致意",
]
WAVE_RIGHT = [
    "右手挥两下", "挥一下右手", "右手打招呼", "右臂挥手", "用右手挥挥手",
    "右手招手", "挥动右手", "右手摆一摆", "请挥右手", "快速挥右手",
    "跟我挥一下右手", "右手挥手致意", "挥挥右手",
]
WAVE_BOTH = [
    "双手挥手打招呼", "两只手一起挥", "双手挥一挥", "左右手都挥起来",
    "挥动双手", "双手招手", "请双手挥手", "两只手挥挥",
]

RELEASE = [
    "把手放下", "放松休息一下", "回到待机姿势", "停下别动了", "取消刚才的动作",
    "放下手臂", "双手放下", "恢复原样", "停止动作", "先把手放下来",
    "休息一下", "回到自然站姿", "别举了，放下", "动作结束", "收手",
    "请放下手", "手臂放下来", "先停一下",
]

LAMP_ON = [
    "打开客厅灯", "开灯", "把灯打开", "客厅灯开一下", "请开灯",
    "把客厅的灯打开", "灯打开", "开启灯光", "帮我开灯", "客厅灯打开",
]
LAMP_OFF = [
    "关掉客厅灯", "关灯", "把灯关掉", "客厅灯关一下", "请关灯",
    "把客厅的灯关掉", "灯关掉", "关闭灯光", "帮我关灯", "客厅灯关掉",
]

CHAT = [
    "今天天气真不错", "你好呀", "你现在开心吗", "给我讲个笑话", "晚安啦",
    "我有点累了", "你叫什么名字", "谢谢你陪我", "今天过得怎么样",
    "你喜欢什么颜色", "陪我聊聊天", "早上好", "你吃饭了吗", "我想听你说话",
    "最近有什么新闻", "你觉得我该休息吗",
]
UNSUPPORTED = [
    "原地后空翻三周", "飞到天花板上去", "把桌子掀翻", "跳一段芭蕾",
    "做个托马斯全旋", "倒立走路", "变成一只猫", "瞬移到月球",
    "把手伸进屏幕里", "表演胸口碎大石",
]
NEGATION = [
    "不要举手", "别挥手", "先别开灯", "不要关灯", "别把左手举起来",
    "不要放下手", "别动灯", "不许挥右手",
]
COMPLEX = [
    "刚才那个别做了，改开客厅灯", "先挥右手再把灯关掉",
    "如果你方便的话 maybe 举一下手", "等我数到三再举手",
]


def expand(queries, answers, reasoning):
    prefixes = ["", "请", "麻烦你", "现在"]
    suffixes = ["", "吧", "一下", "好吗"]
    rows = []
    for q in queries:
        rows.append(row(q, answers, reasoning))
        for p in prefixes[1:]:
            if not q.startswith(p):
                rows.append(row(p + q, answers, reasoning))
        for s in suffixes[1:]:
            if not q.endswith(s):
                rows.append(row(q + s, answers, reasoning))
    return rows


def build() -> list[dict]:
    data = []
    data += expand(RAISE_LEFT, raise_arm("left", "high"), "'左手' -> side left; 举过头顶 -> height high")
    data += expand(RAISE_RIGHT, raise_arm("right", "high"), "'右手' -> side right; 举过头顶 -> height high")
    data += expand(RAISE_BOTH, raise_arm("both", "high"), "'双手' -> side both")
    data += [row(q, raise_arm("left", "mid"), "'左手' -> side left; 稍微/一半 -> height mid") for q in RAISE_LEFT_MID]
    data += [row(q, raise_arm("right", "mid"), "'右手' -> side right; 稍微/一半 -> height mid") for q in RAISE_RIGHT_MID]
    data += expand(WAVE_LEFT, wave("left"), "'左手' -> side left; 挥手")
    data += expand(WAVE_RIGHT, wave("right"), "'右手' -> side right; 挥手")
    data += expand(WAVE_BOTH, wave("both"), "'双手' -> side both; 挥手")
    data += expand(RELEASE, release(), "放下/休息/停止 -> release_pose")
    data += expand(LAMP_ON, lamp("on"), "开灯 -> power on")
    data += expand(LAMP_OFF, lamp("off"), "关灯 -> power off")
    data += [row(q, [], "闲聊，不调用身体工具") for q in CHAT]
    data += [row(q, [], "超出动作库，返回空调用") for q in UNSUPPORTED]
    data += [row(q, [], "否定句，不执行动作") for q in NEGATION]
    data += [row(q, [], "复杂句，留给大脑处理") for q in COMPLEX]

    # Keep a deterministic unique set.
    seen = set()
    unique = []
    for item in data:
        key = item["query"]
        if key in seen:
            continue
        seen.add(key)
        unique.append(item)
    return unique


def main() -> None:
    rows = build()
    out = ROOT / "train.jsonl"
    with out.open("w", encoding="utf-8") as handle:
        for item in rows:
            handle.write(json.dumps(item, ensure_ascii=False) + "\n")
    print(f"wrote {len(rows)} examples to {out}")


if __name__ == "__main__":
    main()
