"""Curated R4 Chinese queries. Refuse contrasts, plus action paraphrases."""

from __future__ import annotations

# 别举手 / 不要举手 → [], distinct from 别举着 → release_pose.
# Nearby paraphrases of frozen misses; no frozen copies.
R4_REFUSE: list[str] = [
    "别举手，先保持这样",
    "别抬手，保持现在这样",
    "不要举手，保持现在这样",
    "不要举手，就维持现在",
    "先别抬手，继续现在的姿势",
    "别把左手举起来，保持不动",
    "不许现在举手",
    "别抬右手，先别动",
    "不要把手举起来",
    "别举手示意，保持原样",
    "先不要举手，就这样",
    "别举起双手，维持现状",
    "不要抬左手，保持现在",
    "不许把手抬起来",
    "先别举手，继续站着",
    "不要举手，维持原姿势",
    "陪我随便聊聊两句",
    "随便聊一会儿天",
    "今天随便聊聊",
    "陪我聊两句闲话",
    "现在几点钟了",
    "来一段侧空翻",
    "刚才抬着的手先放下再关灯",
    "那个动作换成放下手臂",
    "看心情再决定抬不抬左手",
    "等我数到六再挥手",
    "如果你愿意就挥一下右手",
    "先关灯然后举手",
    "刚才那个改成放下",
    "她说不要举手",
    "他说先别挥手",
    "不要举手，先随便聊聊",
]

# Keep 别举着 as release, so prohibition and stop-pose stay distinct.
R4_RELEASE: list[str] = [
    "别举着了，保持站姿",
    "手别举着，放下来",
    "别举着手，恢复站好",
    "双手别举着了",
    "别举着左臂了，放下",
    "右手别举着了",
    "别举着了，站直",
    "不用举着了，放松",
    "左臂别举着了",
    "别举着双手，放下",
    "手别举着了，收手",
    "别举着了，回到站姿",
]

# Nearby paraphrases of the two frozen wave-side misses. No frozen copies.
R4_WAVE: list[tuple[str, str]] = [
    ("跟镜头挥左手一下", "left"),
    ("朝镜头挥一下左手臂", "left"),
    ("左手做个挥手", "left"),
    ("左手做挥手的动作", "left"),
    ("用左手做个挥手动作", "left"),
    ("左手朝镜头挥一挥", "left"),
    ("跟镜头挥右手一下", "right"),
    ("朝镜头挥一下右手臂", "right"),
    ("右手做个挥手", "right"),
    ("右手做挥手的动作", "right"),
    ("用右手做个挥手动作", "right"),
    ("右手朝镜头挥一挥", "right"),
    ("跟镜头挥双手一下", "both"),
    ("双手做个挥手动作", "both"),
    ("两边手臂朝镜头挥一挥", "both"),
    ("左右手一起做个挥手", "both"),
    ("朝镜头挥左手一下", "left"),
    ("朝镜头挥右手一下", "right"),
]

R4_RAISE: list[tuple[str, str, str | None]] = [
    ("把左手往上抬一点", "left", None),
    ("右臂向上抬起来", "right", None),
    ("双手往上举一下", "both", None),
    ("抬起左边胳膊看看", "left", None),
    ("右边那只手举起来示意", "right", None),
    ("左右手都往上抬", "both", None),
    ("把右胳膊举起来给我", "right", None),
    ("左臂举起来示意一下", "left", None),
    ("抬一下左边那只手", "left", None),
    ("把右边手臂往上举", "right", None),
    ("双臂向上抬一下", "both", None),
    ("举起左边胳膊看看", "left", None),
    ("抬起右边胳膊看看", "right", None),
    ("双手举起来示意一下", "both", None),
    ("把左胳膊往上举一点", "left", None),
    ("右臂举起来给我看看", "right", None),
]

R4_LAMP: list[tuple[str, str]] = [
    ("把客厅灯打开一下", "on"),
    ("开一下客厅灯光", "on"),
    ("客厅灯帮我打开", "on"),
    ("把客厅的灯点亮", "on"),
    ("客厅灯光帮我打开", "on"),
    ("把客厅那盏灯打开一下", "on"),
    ("把客厅灯关上一下", "off"),
    ("客厅灯帮我关掉", "off"),
    ("关掉那盏客厅灯", "off"),
    ("客厅灯光给我关掉", "off"),
    ("客厅灯光帮我关上", "off"),
    ("把客厅那盏灯关掉一下", "off"),
]
