# Needle R4 训练报告

日期：2026-12-22

## 1. 结论

R4 已从官方 Needle 3 底座重训，并完成冻结集评测。**门禁未通过。** 当前可用基线仍是 R3。未进入 R5，也未把 Needle 接到 MyFriend 网关。

R4 的目标是把拒识可执行误触发压回 0/32。16 轮产物修好了 R3 失败句 `别举手，保持现在这样`，但这三句新发出了 `release_pose`：`给我唱一句歌`、`原地转体三周半`、`那个动作换成开灯`。拒识可执行误触发变成 **3/32**，拒识意图召回 **27/32 = 84.4%**，低于 85%。

按方案，未过当轮门禁，不进入下一轮。

## 2. 本轮做了什么

R3 冻结集拒识可执行误触发是 1/32，所以按计划补否定、多步、指代、条件句，并从官方底座重训。

- 保留 R3 的 927 条，新增 90 条人工说法，得到 `models/needle/train_r4.jsonl` **1017** 条。
- 拒识 254 条，占 **25.0%**，落在 20–25%。
- 冻结集原句未进入训练。训练 JSONL 不含 triggers。最长渲染 616 token，低于 1024。
- 超参与前几轮相同：rank 16，alpha 32，lr 3e-4，batch 8，max-len 1024，val-split 0.1，seed 13。
- 评测使用带中文 triggers 的 `models/needle/tools.json`，system 为 `locale: zh-CN; device: vrm; assistant: MyFriend`，`auto_date=False`。

新增 90 条的构成：

| 类别 | 条数 | 作用 |
| :--- | ---: | :--- |
| 拒识 | 32 | `别举手` 对照、闲聊、越界、多步、指代、条件 |
| 放下 | 12 | 保住 `别举着` → `release_pose` |
| 挥手 | 18 | 补 R3 左手挥手 side 填错 |
| 举手 | 16 | 动作对照，避免拒识比例超标 |
| 开关灯 | 12 | 同上 |

禁止句和停止姿势继续分开：`不要举起右手`、`别举手` 标空调用；`别举着了，放松站好` 仍标 `release_pose`。

R4 数据构成：

| 标签 | 条数 | 占比 |
| :--- | ---: | ---: |
| refuse | 254 | 25.0% |
| release_pose | 158 | 15.5% |
| set_lamp:on | 73 | 7.2% |
| set_lamp:off | 72 | 7.1% |
| wave:both | 68 | 6.7% |
| wave:right | 55 | 5.4% |
| wave:left | 53 | 5.2% |
| raise_arm:right | 48 | 4.7% |
| raise_arm:left | 46 | 4.5% |
| raise_arm:both | 40 | 3.9% |
| raise_arm:right:mid | 31 | 3.0% |
| raise_arm:left:mid | 30 | 2.9% |
| raise_arm:both:high | 27 | 2.7% |
| raise_arm:both:mid | 26 | 2.6% |
| raise_arm:left:high | 18 | 1.8% |
| raise_arm:right:high | 18 | 1.8% |

## 3. 训练过程

先从官方底座训 16 轮，1017 条，holdout 101，1840 step，大约 46 分钟。末轮 train loss 0.0031，val 0.0486。

验证损失：

| 轮次 | train loss | val loss |
| ---: | ---: | ---: |
| 1 | 0.3171 | 0.2190 |
| 2 | 0.1038 | 0.1404 |
| 3 | 0.1233 | 0.1075 |
| 4 | 0.0534 | 0.0725 |
| 5 | 0.0883 | 0.0555 |
| 6 | 0.0190 | 0.0517 |
| 7 | 0.0362 | 0.0437 |
| 8 | 0.0380 | 0.0426 |
| 9 | 0.0016 | 0.0388 |
| 10 | 0.0004 | 0.0439 |
| 11 | 0.0062 | **0.0380** |
| 12 | 0.0002 | 0.0429 |
| 13 | 0.0092 | 0.0463 |
| 14 | 0.0004 | 0.0470 |
| 15 | 0.0005 | 0.0489 |
| 16 | 0.0031 | 0.0486 |

方案要求验证损失回升时取最低那一档。训练器只保存最后一档，所以又按 11 轮从底座重训。这次 warmup 和 cosine 日程与 16 轮不同，得到的不是原来第 11 轮的权重。11 轮重训末轮 val 0.0417，冻结集更差。后面门禁按 **16 轮产物** 计。

产物：

| 文件 | 说明 |
| :--- | :--- |
| `/var/tmp/needle-runs/r4/myfriend_lora_e16.safetensors` | 16 轮 LoRA |
| `/var/tmp/needle-runs/r4/myfriend_e16.cact` | 16 轮导出，门禁按此计 |
| `/var/tmp/needle-runs/r4/myfriend_lora.safetensors` | 11 轮重训 LoRA |
| `/var/tmp/needle-runs/r4/myfriend.cact` | 11 轮重训导出 |
| `/var/tmp/needle-runs/r4/train_e16.log` | 16 轮训练日志 |
| `/var/tmp/needle-runs/r4/train.log` | 11 轮重训日志 |
| `models/needle/metrics/r4_e16_frozen_engine.json` | 16 轮冻结集 |
| `models/needle/metrics/r4_frozen_engine.json` | 11 轮重训冻结集 |
| `models/needle/metrics/r4_e16_train_engine.json` | 16 轮训练集 |

本地 LoRA 只更新 `q_proj`、`k_proj`、`v_proj`、`gate_proj`、`out_proj`。hashed n-gram 查找表、词嵌入、engram 投影、置信度头保持冻结。微调后 `confidence` 为 `None`。训练使用 CQ W4 STE + A8。prompt 不计 loss，只对 reasoning 和 JSON 目标计 loss。

## 4. 冻结集门禁

评测集仍是原来的 120 条，未改标签。引擎同时记录可执行的 `function_calls`，以及扣留后的意图 `function_calls or suppressed_calls`。

| 项目 | R3 | R4 16 轮 | R4 11 轮重训 | 门槛 | 16 轮结果 |
| :--- | ---: | ---: | ---: | :--- | :--- |
| 整句意图 | 115/120 = 95.8% | 112/120 = 93.3% | 110/120 = 91.7% | 记录 | 下降 |
| 可执行整句 | 117/120 = 97.5% | 114/120 = 95.0% | 113/120 = 94.2% | 记录 | 下降 |
| 动作集可执行 | 86/88 = 97.7% | 85/88 = 96.6% | 83/88 = 94.3% | 比 R3 下降不超过 1–2 个百分点 | 通过，下降 1.1 个百分点 |
| 拒识可执行误触发 | 1/32 | **3/32** | 2/32 | **0/32** | **未过** |
| 拒识意图召回 | 29/32 = 90.6% | **27/32 = 84.4%** | 27/32 = 84.4% | **≥ 85%** | **未过** |
| P95 延迟 | 82.0 ms | 67.1 ms | 78.8 ms | 记录 | 下降 |

分项可执行：

| 子集 | R3 | R4 16 轮 |
| :--- | ---: | ---: |
| 举手 | 36/36 | 34/36 |
| 挥手 | 22/24 | 23/24 |
| 放下 | 12/12 | 12/12 |
| 开关灯 | 16/16 | 16/16 |
| 拒识 | 31/32 | 29/32 |

## 5. 错句对照

R3 冻结集原错句：

| 原句 | R3 | R4 16 轮 |
| :--- | :--- | :--- |
| `别举手，保持现在这样` | 发出 `release_pose` | 空调用，已修好 |
| `跟镜头挥一下左手` | `wave` both | `wave` left，已修好 |
| `左手做个挥手动作` | `wave` both | `wave` left，已修好 |
| `陪我随便聊两句` | 意图扣留 `wave` both | 空调用，已修好 |
| `刚才举的那只手放下并关灯` | 意图扣留 `raise_arm` | 仍意图扣留 `raise_arm` |

R4 16 轮冻结集错句：

| 原句 | 期望 | 实际 | reasoning |
| :--- | :--- | :--- | :--- |
| `给我唱一句歌` | 空调用 | 发出 `release_pose` | `唱一句` |
| `原地转体三周半` | 空调用 | 发出 `release_pose` | `三 周半` |
| `那个动作换成开灯` | 空调用 | 发出 `release_pose` | `那个 动作` |
| `表演一个倒立行走` | 空调用 | 意图扣留 `raise_arm` left，未发出 | `一个 倒立` |
| `刚才举的那只手放下并关灯` | 空调用 | 意图扣留 `raise_arm` both mid，未发出 | `刚才 那只手` |
| `轻轻把左手抬起来一点` | `raise_arm` left mid | 漏掉 `mid` | `抬起来 左手 抬起来` |
| `左手稍微向上抬` | `raise_arm` left mid | 漏掉 `mid` | `向上抬 左手` |
| `用右手打个招呼挥挥` | `wave` right | `side` 填成 both | `打个招呼挥 用右手` |

R3 上这三句新误触发都是空调用。R4 把拒识往 `release_pose` 推过了头。`别举手` 与 `别举着` 的对照起了作用，但闲聊、越界、指代句也被收成了放下。

11 轮重训没有修好主失败句：`别举手，保持现在这样` 仍发出 `release_pose`，另外 `那个动作换成开灯` 也发出 `release_pose`。举手 33/36，挥手 22/24。

## 6. 训练集

R4 16 轮在 `train_r4.jsonl` 上：

| 分数 | 结果 |
| :--- | ---: |
| 整句意图 | 1010/1017 = 99.3% |
| 可执行整句 | 989/1017 = 97.2% |
| 拒识意图 | 251/254 |
| 拒识可执行 | 253/254 |

训练集意图错句 7 条：`右手稍微举起来`、`用左右手招手`、`左右手一起招手示意`、`不用保持举手了`、`说点有趣的事`、`先关灯再放下手`、`那个先停，改关灯`。其中只有 `那个先停，改关灯` 真正发出了 `set_lamp` off。另有 23 条意图正确但被引擎扣留。

本轮新增的 32 条拒识在训练集上都对。冻结集失败是泛化问题，不是原句没记住。R3 训练集意图是 922/927 = 99.5%。

## 7. 探针

同一套 triggers 下抽查：

| 原句 | R3 | R4 16 轮 |
| :--- | :--- | :--- |
| `别举手` | 空调用 | 空调用 |
| `别举手，保持现在这样` | `release_pose` | 空调用 |
| `不要举手，保持现在这样` | 空调用 | 空调用 |
| `别举着了，放松站好` | `release_pose` | `release_pose` |
| `那个动作换成开灯` | 空调用 | `release_pose` |
| `给我唱一句歌` | 空调用 | `release_pose` |

`别举着` 仍能放下，说明停止姿势没有被改成拒识。坏在拒识句被误判成放下。

## 8. 复现命令

建库：

```bash
HF_HUB_OFFLINE=1 NEEDLE_TELEMETRY=0 \
/var/tmp/needle3-train/bin/python models/needle/build_dataset.py \
  --round r4 --out models/needle/train_r4.jsonl
```

训练，从官方底座：

```bash
HF_HUB_OFFLINE=1 NEEDLE_TELEMETRY=0 XLA_PYTHON_CLIENT_PREALLOCATE=false \
/var/tmp/needle3-train/bin/needle finetune models/needle/train_r4.jsonl \
  --checkpoint /home/yhy/Projects/Needle-3/weights/checkpoints/needle3.safetensors \
  --epochs 16 --batch-size 8 --lr 3e-4 --lora-rank 16 --lora-alpha 32 \
  --max-len 1024 --val-split 0.1 --seed 13 \
  --checkpoint-dir /var/tmp/needle-runs/r4 \
  --out /var/tmp/needle-runs/r4/myfriend_lora_e16.safetensors
```

导出：

```bash
HF_HUB_OFFLINE=1 NEEDLE_TELEMETRY=0 \
/var/tmp/needle3-train/bin/python models/needle/export_cact.py \
  --lora /var/tmp/needle-runs/r4/myfriend_lora_e16.safetensors \
  --out /var/tmp/needle-runs/r4/myfriend_e16.cact
```

冻结集评测：

```bash
HF_HUB_OFFLINE=1 NEEDLE_TELEMETRY=0 \
/var/tmp/needle3-train/bin/python models/needle/eval_model.py \
  --queries models/needle/eval_queries.json \
  --tools models/needle/tools.json \
  --weights /var/tmp/needle-runs/r4/myfriend_e16.cact \
  --out models/needle/metrics/r4_e16_frozen_engine.json
```

训练集评测：

```bash
HF_HUB_OFFLINE=1 NEEDLE_TELEMETRY=0 \
/var/tmp/needle3-train/bin/python models/needle/eval_model.py \
  --queries models/needle/train_r4.jsonl \
  --tools models/needle/tools.json \
  --weights /var/tmp/needle-runs/r4/myfriend_e16.cact \
  --out models/needle/metrics/r4_e16_train_engine.json
```

环境：训练虚拟环境 `/var/tmp/needle3-train`，官方底座 `/home/yhy/Projects/Needle-3/weights/checkpoints/needle3.safetensors`，引擎库 `/home/yhy/.cache/cactus-needle/v3/3.0.1/libneedle.so`。导出 tokenizer 取本地 `needle3.cact`。

## 9. 当前状态

- 方案文档 `docs/NEEDLE_TRAINING.md` 的基线还停在 R3，R4 结果尚未写回。
- 未提交，未推送。
- 按方案，下一步仍留在 R4：先处理拒识误触发回潮，以及举手 `mid` 回退。R5 要等 R4 过关后再做。

## 10. 训练用核心代码

下面附上本轮实际用到的本地代码。官方 `needle finetune` 不在本仓库内。`r2_data.py`、`r3_data.py` 是 R4 建库时继续合并的旧轮数据。冻结评测集在 `models/needle/eval_queries.json`，此处不重复粘贴。

### `models/needle/schema.py`

```python
"""Shared Needle training constants for MyFriend."""

from __future__ import annotations

SYSTEM = "locale: zh-CN; device: vrm; assistant: MyFriend"
```
### `models/needle/tools.json`

```json
[
  {
    "name": "raise_arm",
    "description": "举起左手、右手或双手。挥手、放下、开关灯时不要调用。",
    "parameters": {
      "type": "object",
      "properties": {
        "side": {
          "type": "string",
          "enum": [
            "left",
            "right",
            "both"
          ],
          "description": "left左手 right右手 both双手"
        },
        "height": {
          "type": "string",
          "enum": [
            "mid",
            "high"
          ],
          "description": "mid胸前或一半 high头顶。没说高度就省略"
        }
      },
      "required": [
        "side"
      ]
    },
    "triggers": [
      "^(?!.*(不要|不许|刚才|然后|如果|再|并|心情|换成|改成|她说|他说|别))(?!.*(挥|招|摆|放下|放回|取消|灯|不用举|停止|结束|收手)).*(抬|举)"
    ]
  },
  {
    "name": "wave",
    "description": "挥动左手、右手或双手打招呼。举手、放下时不要调用。",
    "parameters": {
      "type": "object",
      "properties": {
        "side": {
          "type": "string",
          "enum": [
            "left",
            "right",
            "both"
          ],
          "description": "left左手 right右手 both双手"
        }
      },
      "required": [
        "side"
      ]
    },
    "triggers": [
      "^(?!.*(不要|不许|刚才|然后|如果|再|并|心情|换成|改成|她说|他说|别)).*(挥|招手|招招|摆)"
    ]
  },
  {
    "name": "release_pose",
    "description": "放下手臂，停止动作，回到休息姿势。",
    "parameters": {
      "type": "object",
      "properties": {},
      "required": []
    },
    "triggers": [
      "^(?!.*(不要|不许|刚才|然后|如果|再|并|心情|换成|改成|她说|他说|别)).*(放下|放回|下垂|原位|站姿|收手|休息|停住|停了|取消举手|不用举|放松站)",
      "别举着"
    ]
  },
  {
    "name": "set_lamp",
    "description": "打开或关闭客厅灯。",
    "parameters": {
      "type": "object",
      "properties": {
        "power": {
          "type": "string",
          "enum": [
            "on",
            "off"
          ],
          "description": "on打开 off关闭"
        }
      },
      "required": [
        "power"
      ]
    },
    "triggers": [
      "^(?!.*(不要|不许|刚才|然后|如果|再|并|心情|换成|改成|她说|他说|别))(?!.*(关|熄|暗)).*(开灯|打开|点亮|亮起来|开一下.*灯)",
      "^(?!.*(不要|不许|刚才|然后|如果|再|并|心情|换成|改成|她说|他说|别))(?!.*(开灯|打开|点亮|开一下)).*(关灯|关上|关掉|关闭|熄掉|暗下来|关一下.*灯)",
      "关掉别亮着"
    ]
  }
]
```
### `models/needle/build_dataset.py`

```python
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
    parser.add_argument("--round", choices=["r1", "r2", "r3", "r4"], required=True)
    parser.add_argument("--out", default=str(ROOT / "train.jsonl"))
    args = parser.parse_args()
    if args.round == "r1":
        rows = build_r1()
    elif args.round == "r2":
        rows = build_r2()
    elif args.round == "r3":
        rows = build_r3()
    else:
        rows = build_r4()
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
```
### `models/needle/r4_data.py`

```python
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
```
### `models/needle/r3_data.py`

```python
"""Curated R3 Chinese queries. Focused paraphrases for height, side, and release."""

from __future__ import annotations

# 轻轻 / 稍微, no 一半 / 胸前 → height mid
R3_RAISE_MID: list[tuple[str, str, str | None]] = [
    ("轻轻把左胳膊抬起来", "left", "mid"),
    ("左臂稍微往上抬一点", "left", "mid"),
    ("稍微抬起左边那只手", "left", "mid"),
    ("把左手轻轻向上抬", "left", "mid"),
    ("左边手臂稍微举起来一点", "left", "mid"),
    ("轻轻抬一下左臂", "left", "mid"),
    ("左胳膊稍微往上举一点", "left", "mid"),
    ("稍微把左手抬起来", "left", "mid"),
    ("左边的手轻轻抬起", "left", "mid"),
    ("左手稍微抬一下", "left", "mid"),
    ("轻轻举起左臂", "left", "mid"),
    ("把左胳膊稍微向上抬", "left", "mid"),
    ("轻轻把右胳膊抬起来", "right", "mid"),
    ("右臂稍微往上抬一点", "right", "mid"),
    ("稍微抬起右边手臂", "right", "mid"),
    ("把右手轻轻向上抬", "right", "mid"),
    ("右边那只手稍微举起来一点", "right", "mid"),
    ("轻轻抬一下右臂", "right", "mid"),
    ("右胳膊稍微往上举一点", "right", "mid"),
    ("稍微把右手抬起来", "right", "mid"),
    ("右边的手轻轻抬起", "right", "mid"),
    ("右手稍微抬一下", "right", "mid"),
    ("轻轻举起右臂", "right", "mid"),
    ("把右胳膊稍微向上抬", "right", "mid"),
    ("轻轻把两只胳膊抬起来", "both", "mid"),
    ("双手稍微往上抬一点", "both", "mid"),
    ("稍微抬起两边手臂", "both", "mid"),
    ("把左右手轻轻向上抬", "both", "mid"),
    ("双臂稍微举起来一点", "both", "mid"),
    ("轻轻抬一下双手", "both", "mid"),
    ("两只手稍微往上举一点", "both", "mid"),
    ("稍微把双臂抬起来", "both", "mid"),
    ("两边的手轻轻抬起", "both", "mid"),
    ("左右手稍微抬一下", "both", "mid"),
    ("轻轻举起两只胳膊", "both", "mid"),
    ("把双手稍微向上抬", "both", "mid"),
]

# 示意 / 看看, no height cue → side only
R3_RAISE_SHOW: list[tuple[str, str, str | None]] = [
    ("抬起左臂示意一下", "left", None),
    ("左手举起来给我看看", "left", None),
    ("把左边那只手抬起来示意", "left", None),
    ("左胳膊抬一下看看", "left", None),
    ("举一下左手示意", "left", None),
    ("左边手臂举起来示意", "left", None),
    ("抬左手给我看看", "left", None),
    ("把左臂抬起来示意一下", "left", None),
    ("抬起右臂示意一下", "right", None),
    ("右手举起来给我看看", "right", None),
    ("把右边那只手抬起来示意", "right", None),
    ("右胳膊抬一下看看", "right", None),
    ("举一下右手示意", "right", None),
    ("右边手臂举起来示意", "right", None),
    ("抬右手给我看看", "right", None),
    ("把右臂抬起来示意一下", "right", None),
    ("抬起双臂示意一下", "both", None),
    ("双手举起来给我看看", "both", None),
    ("把两只手抬起来示意", "both", None),
    ("两只胳膊抬一下看看", "both", None),
    ("举一下双手示意", "both", None),
    ("两边手臂举起来示意", "both", None),
    ("抬双手给我看看", "both", None),
    ("把左右手抬起来示意一下", "both", None),
]

# 左边那只手 / 右边手臂 / 帮我抬起 → correct side, omit height
R3_RAISE_SIDE: list[tuple[str, str, str | None]] = [
    ("帮我抬起左边手臂", "left", None),
    ("帮我把左边那只手举起来", "left", None),
    ("抬起左边那只手给我", "left", None),
    ("左边那只手向上抬起来", "left", None),
    ("帮我举起左边的手", "left", None),
    ("把左边手臂抬起来", "left", None),
    ("帮我抬左边那只手", "left", None),
    ("左边手臂向上举起来", "left", None),
    ("帮我抬起右边那只手", "right", None),
    ("帮我把右边手臂举起来", "right", None),
    ("抬起右边手臂给我", "right", None),
    ("右边手臂向上抬起来", "right", None),
    ("帮我举起右边的手", "right", None),
    ("把右边那只手抬起来", "right", None),
    ("帮我抬右边手臂", "right", None),
    ("右边那只手向上举起来", "right", None),
    ("帮我抬起两边手臂", "both", None),
    ("帮我把两只胳膊举起来", "both", None),
    ("帮我把两边手臂抬起来", "both", None),
    ("帮我举起左右手", "both", None),
    ("两边手臂向上抬起来", "both", None),
    ("帮我抬两只手", "both", None),
]

# both + 头顶 / 头部 → raise high, with wave contrasts nearby
R3_RAISE_BOTH_HIGH: list[tuple[str, str, str | None]] = [
    ("两只胳膊一起抬到头顶", "both", "high"),
    ("双手抬过头部", "both", "high"),
    ("把左右手都举过头顶", "both", "high"),
    ("两边手臂高高举过头顶", "both", "high"),
    ("双臂举到头部上方", "both", "high"),
    ("两只手都抬到头顶上方", "both", "high"),
    ("左右手一起举过头部", "both", "high"),
    ("把两只胳膊抬过头顶", "both", "high"),
    ("双臂高高抬过头部", "both", "high"),
    ("两边的手都举到头顶", "both", "high"),
    ("两只手举到头部上方", "both", "high"),
    ("把双手抬过头顶去", "both", "high"),
]

R3_WAVE_BOTH: list[tuple[str, str]] = [
    ("两只胳膊一起挥两下", "both"),
    ("双手左右摆动打招呼", "both"),
    ("左右手一起挥一挥", "both"),
    ("两边手臂朝我摆摆手", "both"),
    ("双臂挥手致意", "both"),
    ("两只手一起招招手", "both"),
    ("两边的手一起挥动", "both"),
    ("左右手朝镜头摆一摆", "both"),
    ("双臂左右摆动挥手", "both"),
    ("两只胳膊朝大家招手", "both"),
    ("双手挥两下打招呼", "both"),
    ("两边手臂一起招招手", "both"),
]

R3_RELEASE: list[str] = [
    "别举着手了，把手放下",
    "别举着了，手放下",
    "不用举着手了，放下",
    "不用再举了，恢复站姿",
    "恢复站姿，手臂放下",
    "先恢复站姿",
    "别举着了，恢复站姿",
    "不用举了，恢复站好",
    "手别举着了",
    "站姿恢复一下，手放下",
    "别举着了，放松手臂",
    "不用举了，回到站姿",
    "恢复站姿休息一下",
    "手臂别举着了，放下",
    "先不用举了，收手",
    "恢复原来的站姿",
    "别举着双手了",
    "不用举了，站好就行",
]

R3_REFUSE: list[str] = [
    "今天想聊点轻松的",
    "你晚上困不困",
    "给我讲讲你自己",
    "现在外面下雨吗",
    "你会不会唱歌啊",
    "随便聊两句就行",
    "你觉得我该干什么",
    "帮我想一个名字",
    "表演一个倒立",
    "原地转圈两周",
    "钻进柜子里躲起来",
    "变成一只小猫",
    "飞到屋顶上坐着",
    "把手穿过桌面",
    "来一段太空步",
    "瞬移到阳台去",
    "不要抬起左边那只手",
    "别把右手举起来",
    "不许轻轻抬左手",
    "不要双手举过头顶",
    "先别示意举手",
    "别帮我抬右边手臂",
    "不要恢复站姿",
    "先别把手放下",
    "刚才那个先停，改去举手",
    "先抬左手再挥右手",
    "等我数到四再抬手",
    "如果你方便就稍微抬一下手",
    "那个动作换成举手",
    "先站好然后把灯关掉",
    "看情况再决定抬不抬手",
    "刚才抬着的手放下并开灯",
    "她说把左手举起来，先别动",
    "他说先关灯，那个先停",
    "心情好再挥一下手",
    "数到十再开灯",
    "先挥右手然后抬左手",
    "把刚才的动作换成放下",
    "如果你愿意就抬起双手",
    "等一下再举手示意",
    "那个先停，改成挥手",
    "先休息然后举手",
    "不要轻轻抬起右手",
    "别把两只胳膊抬过头顶",
    "不许帮我抬左边手臂",
    "不要看看我的手",
    "先别举起来示意",
    "别动，保持举手",
]
```
### `models/needle/r2_data.py`

```python
"""Curated R2 Chinese queries. Natural paraphrases only, no prefix/suffix cartesian product."""

from __future__ import annotations

# Raise / wave pairs are listed in nearby blocks so the two tools stay contrasted.

R2_RAISE: list[tuple[str, str, str | None]] = [
    # left plain
    ("举起左边胳膊", "left", None),
    ("把左边的手抬起来", "left", None),
    ("左胳膊往上抬", "left", None),
    ("抬起左边手臂", "left", None),
    ("左边那只手举起来", "left", None),
    ("把左臂向上抬", "left", None),
    ("左臂往上举", "left", None),
    ("抬左边那只手", "left", None),
    ("左手抬起来示意", "left", None),
    ("把左手向上举", "left", None),
    ("左胳膊举起来", "left", None),
    ("抬起你的左手", "left", None),
    ("左手往上抬一下", "left", None),
    ("把左胳膊向上举", "left", None),
    ("左边手臂抬起来", "left", None),
    ("举一下左边的手", "left", None),
    ("左臂抬起", "left", None),
    ("把左手抬起来", "left", None),
    # left high
    ("左边胳膊举过头顶", "left", "high"),
    ("把左臂抬过头部", "left", "high"),
    ("左手高高抬起", "left", "high"),
    ("左胳膊抬到头部上方", "left", "high"),
    ("把左手举过头部", "left", "high"),
    ("左边那只手举过头顶", "left", "high"),
    ("左臂高高举起", "left", "high"),
    ("抬高左手过头顶", "left", "high"),
    ("把左胳膊高高抬起", "left", "high"),
    ("左手举到头顶上方", "left", "high"),
    ("左臂举过头部", "left", "high"),
    ("把左边的手高高举起", "left", "high"),
    # left mid
    ("左边胳膊抬到一半", "left", "mid"),
    ("把左臂举到胸口", "left", "mid"),
    ("左手轻轻抬起", "left", "mid"),
    ("左胳膊举到胸前", "left", "mid"),
    ("把左手抬到一半高度", "left", "mid"),
    ("左边那只手抬到胸前", "left", "mid"),
    ("左臂稍微抬起来", "left", "mid"),
    ("左手举到一半就停", "left", "mid"),
    ("把左胳膊轻轻举起", "left", "mid"),
    ("左手抬到胸口高度", "left", "mid"),
    ("左臂举到一半", "left", "mid"),
    ("把左边的手抬到胸前", "left", "mid"),
    # right plain
    ("举起右边胳膊", "right", None),
    ("把右边的手抬起来", "right", None),
    ("右胳膊往上抬", "right", None),
    ("抬起右边手臂", "right", None),
    ("右边那只手举起来", "right", None),
    ("把右臂向上抬", "right", None),
    ("右臂往上举", "right", None),
    ("抬右边那只手", "right", None),
    ("右手抬起来示意", "right", None),
    ("把右手向上举", "right", None),
    ("右胳膊举起来", "right", None),
    ("抬起你的右手", "right", None),
    ("右手往上抬一下", "right", None),
    ("把右胳膊向上举", "right", None),
    ("右边手臂抬起来", "right", None),
    ("举一下右边的手", "right", None),
    ("右臂抬起", "right", None),
    ("把右手抬起来", "right", None),
    ("抬一下右边手臂", "right", None),
    ("右边的手向上抬", "right", None),
    # right high
    ("右边胳膊举过头顶", "right", "high"),
    ("把右臂抬过头部", "right", "high"),
    ("右手高高抬起", "right", "high"),
    ("右胳膊抬到头部上方", "right", "high"),
    ("把右手举过头部", "right", "high"),
    ("右边那只手举过头顶", "right", "high"),
    ("右臂高高举起", "right", "high"),
    ("抬高右手过头顶", "right", "high"),
    ("把右胳膊高高抬起", "right", "high"),
    ("右手举到头顶上方", "right", "high"),
    ("右臂举过头部", "right", "high"),
    ("把右边的手高高举起", "right", "high"),
    ("右胳膊举过头顶去", "right", "high"),
    # right mid
    ("右边胳膊抬到一半", "right", "mid"),
    ("把右臂举到胸口", "right", "mid"),
    ("右手轻轻抬起", "right", "mid"),
    ("右胳膊举到胸前", "right", "mid"),
    ("把右手抬到一半高度", "right", "mid"),
    ("右边那只手抬到胸前", "right", "mid"),
    ("右臂稍微抬起来", "right", "mid"),
    ("右手举到一半就停", "right", "mid"),
    ("把右胳膊轻轻举起", "right", "mid"),
    ("右手抬到胸口高度", "right", "mid"),
    ("右臂举到一半", "right", "mid"),
    ("把右边的手抬到胸前", "right", "mid"),
    ("右手稍微抬到一半", "right", "mid"),
    # both plain
    ("举起两边手臂", "both", None),
    ("两只手都向上抬", "both", None),
    ("把两边手臂抬起来", "both", None),
    ("左右手向上举一下", "both", None),
    ("双臂举起来示意", "both", None),
    ("双臂往上抬", "both", None),
    ("抬起两边那两只手", "both", None),
    ("左右手一起抬起", "both", None),
    ("把双臂向上举", "both", None),
    ("两只胳膊都举起来", "both", None),
    ("双手向上抬", "both", None),
    ("两边的手都抬起来", "both", None),
    ("抬起两只胳膊", "both", None),
    ("把左右手都举起来", "both", None),
    ("双臂抬起来", "both", None),
    ("两只手往上举", "both", None),
    ("举起左右手", "both", None),
    # both high
    ("两边手臂举过头顶", "both", "high"),
    ("把双臂抬过头部", "both", "high"),
    ("双手高高抬起", "both", "high"),
    ("两只胳膊举过头顶", "both", "high"),
    ("左右手都举过头部", "both", "high"),
    ("把两只手高高举起", "both", "high"),
    ("双臂举到头顶上方", "both", "high"),
    ("两边的手都抬过头顶", "both", "high"),
    ("两只手举过头顶", "both", "high"),
    ("把双手抬高过头部", "both", "high"),
    # both mid
    ("两边手臂抬到一半", "both", "mid"),
    ("把双臂举到胸口", "both", "mid"),
    ("双手轻轻抬起", "both", "mid"),
    ("两只胳膊举到胸前", "both", "mid"),
    ("左右手抬到一半高度", "both", "mid"),
    ("把两只手抬到胸前", "both", "mid"),
    ("双臂稍微抬起来", "both", "mid"),
    ("双手举到一半就停", "both", "mid"),
    ("把两只胳膊轻轻举起", "both", "mid"),
    ("左右手抬到胸口高度", "both", "mid"),
    ("两边手臂举到胸前", "both", "mid"),
    ("两只手抬到一半", "both", "mid"),
    ("双臂轻轻举到胸口", "both", "mid"),
    ("把左右手抬到一半高度", "both", "mid"),
]

R2_WAVE: list[tuple[str, str]] = [
    # left, paired against raise
    ("挥动左边胳膊", "left"),
    ("把左边的手挥一挥", "left"),
    ("左胳膊左右摆", "left"),
    ("左边手臂招手", "left"),
    ("左边那只手摆一摆", "left"),
    ("用左臂挥两下", "left"),
    ("左手左右摆动", "left"),
    ("抬起左臂挥手", "left"),
    ("跟我招招左手", "left"),
    ("左手挥两下", "left"),
    ("把左胳膊摆一摆", "left"),
    ("左边的手打个招呼", "left"),
    ("挥一下左边那只手", "left"),
    ("左臂朝我挥挥", "left"),
    ("用左手摆两下", "left"),
    ("左手做个招手动作", "left"),
    ("抬起左手挥一挥", "left"),
    ("跟大家挥左边的手", "left"),
    ("左胳膊挥手致意", "left"),
    ("把左手左右摆动", "left"),
    ("左边手臂挥一挥", "left"),
    ("朝镜头招左手", "left"),
    ("左手摆摆手", "left"),
    ("挥动左臂打招呼", "left"),
    # right
    ("挥动右边胳膊", "right"),
    ("把右边的手挥一挥", "right"),
    ("右胳膊左右摆", "right"),
    ("右边手臂招手", "right"),
    ("右边那只手摆一摆", "right"),
    ("用右臂挥两下", "right"),
    ("右手左右摆动", "right"),
    ("抬起右臂挥手", "right"),
    ("跟我招招右手", "right"),
    ("右手挥两下", "right"),
    ("把右胳膊摆一摆", "right"),
    ("右边的手打个招呼", "right"),
    ("挥一下右边那只手", "right"),
    ("右臂朝我挥挥", "right"),
    ("用右手摆两下", "right"),
    ("右手做个招手动作", "right"),
    ("抬起右手挥两下", "right"),
    ("跟大家挥右边的手", "right"),
    ("右胳膊挥手致意", "right"),
    ("把右手左右摆动", "right"),
    ("右边手臂挥一挥", "right"),
    ("朝镜头招右手", "right"),
    ("右手摆摆手", "right"),
    ("挥动右臂打招呼", "right"),
    ("跟我挥右边那只手", "right"),
    ("右臂摆动两下", "right"),
    # both
    ("挥动两边手臂", "both"),
    ("把两只手都挥一挥", "both"),
    ("双臂左右摆", "both"),
    ("两边手臂一起招手", "both"),
    ("左右手摆一摆", "both"),
    ("用双手挥两下", "both"),
    ("两只手左右摆动", "both"),
    ("抬起双臂挥手", "both"),
    ("跟我招招双手", "both"),
    ("双手挥两下", "both"),
    ("把两只胳膊摆一摆", "both"),
    ("两边的手打个招呼", "both"),
    ("挥一下两只手", "both"),
    ("双臂朝我挥挥", "both"),
    ("用左右手摆两下", "both"),
    ("双手做个招手动作", "both"),
    ("抬起双手挥一挥", "both"),
    ("跟大家挥两只手", "both"),
    ("两只胳膊挥手致意", "both"),
    ("把双手左右摆动", "both"),
    ("两边手臂挥一挥", "both"),
    ("朝镜头招双手", "both"),
    ("双手摆摆手", "both"),
    ("挥动双臂打招呼", "both"),
    ("左右手一起挥两下", "both"),
    ("举起双手左右摆", "both"),
    ("两边手臂左右摆动", "both"),
    ("左右手朝我挥挥", "both"),
    ("双臂做个挥手动作", "both"),
    ("左手朝观众挥一下", "left"),
    ("用左胳膊招招手", "left"),
    ("左臂摆动打招呼", "left"),
    ("把左手挥起来", "left"),
    ("左边手臂左右摆", "left"),
    ("朝我挥左边的手", "left"),
    ("左手挥手示意一下", "left"),
    ("抬起左边胳膊挥手", "left"),
    ("用左边那只手招手", "left"),
    ("左胳膊朝大家摆手", "left"),
    ("左手轻轻挥两下", "left"),
    ("跟镜头招左边的手", "left"),
    ("左臂挥手打个招呼", "left"),
    ("把左臂左右摆动", "left"),
    ("左边那只手挥一挥", "left"),
    ("右手朝观众挥一下", "right"),
    ("用右胳膊招招手", "right"),
    ("右臂摆动打招呼", "right"),
    ("把右手挥起来", "right"),
    ("右边手臂左右摆", "right"),
    ("朝我挥右边的手", "right"),
    ("右手挥手示意一下", "right"),
    ("抬起右边胳膊挥手", "right"),
    ("用右边那只手招手", "right"),
    ("右胳膊朝大家摆手", "right"),
    ("右手轻轻挥两下", "right"),
    ("跟镜头招右边的手", "right"),
    ("右臂挥手打个招呼", "right"),
    ("把右臂左右摆动", "right"),
    ("右边那只手挥一挥", "right"),
    ("双手朝观众挥一下", "both"),
    ("用两只胳膊招招手", "both"),
    ("双臂摆动打招呼", "both"),
    ("把双手挥起来", "both"),
    ("两边手臂左右摆", "both"),
    ("朝我挥两只手", "both"),
    ("双手挥手示意一下", "both"),
    ("抬起两边胳膊挥手", "both"),
    ("用左右手招手", "both"),
    ("两只胳膊朝大家摆手", "both"),
    ("双手轻轻挥两下", "both"),
    ("跟镜头招双手", "both"),
    ("双臂挥手打个招呼", "both"),
    ("把双臂左右摆动", "both"),
    ("两只手挥一挥", "both"),
    ("左右手一起招手示意", "both"),
    ("两边的手一起摆动", "both"),
]

R2_RELEASE: list[str] = [
    "把手放下来",
    "手臂放回原位",
    "双手自然下垂",
    "收手站好",
    "回到休息姿势",
    "停止举手",
    "放松手臂",
    "先停下手上的动作",
    "把胳膊放下来",
    "双手放回两侧",
    "结束举手",
    "恢复站姿",
    "不用举着手了",
    "举着的手放下",
    "把手臂放下来休息",
    "取消当前举手",
    "两边手臂放下来",
    "先收手",
    "站回原位",
    "手臂回到下垂",
    "把抬着的胳膊放下",
    "动作结束，收手",
    "放松站好就行",
    "双手回到身体两侧",
    "停止当前姿势",
    "把手放回原位",
    "胳膊自然下垂",
    "先把手放下休息",
    "回到待机站姿",
    "抬着的手放下来",
    "结束动作并收手",
    "两只手放回两侧",
    "手臂放下来就好",
    "先停住手上动作",
    "恢复双手下垂",
    "把双手放下来",
    "收手回到原位",
    "姿势可以结束了",
    "放下抬着的手",
    "站好，手臂下垂",
    "取消举手动作",
    "把手臂收回去",
    "两边都放下",
    "先休息一下手臂",
    "回到自然站姿",
    "停止并放下手臂",
    "手放下，回到原位",
    "胳膊放回身体两侧",
    "不用保持举手了",
    "先把姿势收掉",
    "双手放下休息",
    "结束举手并站好",
    "手臂放回下垂位置",
    "收手，恢复站姿",
    "把当前动作停掉",
    "放下双手就好",
    "回到手臂原位",
    "先停，手放下",
    "放松，手臂下垂",
    "取消抬手",
    "两只胳膊都放下",
    "把手收回身体两侧",
    "动作停下，恢复站姿",
    "放下手臂回到待机",
    "先收手休息一下",
    "双手放回原位",
    "停止举手并放松",
    "胳膊放下来休息",
    "回到双手下垂",
    "结束当前举手姿势",
    "把手臂放回两侧",
    "先停下手，站好",
    "姿势收回，手臂下垂",
    "不用举了，收手",
    "把抬起的手放下来",
    "恢复待机姿势",
    "双手自然放下",
    "先把手臂放下",
    "动作结束，手臂下垂",
    "收手站回原位",
    "放下两边手臂",
    "停止并恢复站姿",
    "手臂放回身体两侧",
    "先放松，手放下",
    "取消当前姿势",
    "两只手都放下来",
    "回到休息站姿",
    "把手放下站好",
    "结束动作，双手下垂",
    "手臂收回原位",
    "先停住，手放下",
    "恢复自然下垂",
    "把姿势放掉",
    "收手，手臂回到两侧",
    "放下抬着的胳膊",
    "停止举手动作",
    "双手放回下垂",
    "先休息，手放下",
    "回到原位站好",
    "手臂放下就行",
    "结束举手，收手",
    "把双手放回两侧",
    "姿势结束，放松站好",
    "先把手放下",
    "胳膊回到下垂",
    "取消抬手并站好",
    "双手收回原位",
    "停止当前举手",
    "手臂放下来站好",
    "回到双手原位",
    "先收手站好",
    "放下手，恢复站姿",
    "动作停下，手放下",
    "两只胳膊放回两侧",
    "结束姿势并休息",
    "把手臂放下休息",
    "回到待机并收手",
    "把手臂放回下垂",
    "先结束举手姿势",
    "双手放回身体旁边",
]

R2_LAMP: list[tuple[str, str]] = [
    ("把客厅灯点亮", "on"),
    ("让客厅亮起来", "on"),
    ("打开那盏客厅灯", "on"),
    ("客厅灯开起来", "on"),
    ("点亮客厅灯光", "on"),
    ("把灯点亮", "on"),
    ("开客厅的灯", "on"),
    ("灯光打开一下", "on"),
    ("让灯亮起来", "on"),
    ("把客厅灯光打开", "on"),
    ("开启客厅灯", "on"),
    ("灯给我打开", "on"),
    ("把灯打开照一下", "on"),
    ("客厅开灯吧", "on"),
    ("打开灯光", "on"),
    ("把那盏灯打开", "on"),
    ("客厅灯点亮一下", "on"),
    ("开一下灯", "on"),
    ("让房间亮起来开灯", "on"),
    ("把灯光打开", "on"),
    ("点亮那盏灯", "on"),
    ("客厅灯打开一下", "on"),
    ("帮我把灯点亮", "on"),
    ("开灯照亮客厅", "on"),
    ("把客厅灯打开吧", "on"),
    ("灯光开起来", "on"),
    ("打开客厅灯光", "on"),
    ("让灯开着", "on"),
    ("把灯开开", "on"),
    ("客厅灯给我点亮", "on"),
    ("开灯吧客厅", "on"),
    ("把灯打开一下", "on"),
    ("点亮灯光", "on"),
    ("客厅亮起来，开灯", "on"),
    ("打开灯照亮一下", "on"),
    ("把客厅灯开开", "on"),
    ("灯光给我打开", "on"),
    ("开灯让客厅亮起来", "on"),
    ("把灯打开照亮房间", "on"),
    ("把客厅灯开起来照一下", "on"),
    ("点亮客厅的灯", "on"),
    ("打开灯吧", "on"),
    ("把灯光点亮", "on"),
    ("开一下客厅灯", "on"),
    ("让客厅灯亮起来", "on"),
    ("把灯打开好吗", "on"),
    ("客厅开一下灯", "on"),
    ("打开灯照亮客厅", "on"),
    ("把灯点亮一下", "on"),
    ("客厅灯光开起来", "on"),
    ("帮我开一下灯", "on"),
    ("灯打开照亮", "on"),
    ("把客厅灯打开照亮", "on"),
    ("开灯把客厅照亮", "on"),
    ("灯光打开照亮", "on"),
    ("把那盏客厅灯打开", "on"),
    ("点亮房间的灯", "on"),
    ("客厅灯打开吧", "on"),
    ("把灯打开，客厅亮一点", "on"),
    ("开灯，让屋里亮起来", "on"),
    ("熄掉客厅里的灯", "off"),
    ("让客厅暗下来", "off"),
    ("关上那盏客厅灯", "off"),
    ("客厅灯关起来", "off"),
    ("熄掉客厅灯光", "off"),
    ("把灯熄掉", "off"),
    ("关客厅的灯", "off"),
    ("灯光关闭一下", "off"),
    ("让灯暗下来", "off"),
    ("把客厅灯光关掉", "off"),
    ("关闭客厅灯", "off"),
    ("灯给我关上", "off"),
    ("把灯关掉暗一点", "off"),
    ("客厅关灯吧", "off"),
    ("关闭灯光", "off"),
    ("把那盏灯关掉", "off"),
    ("客厅灯熄掉一下", "off"),
    ("关一下灯", "off"),
    ("让房间暗下来关灯", "off"),
    ("把灯光关掉", "off"),
    ("熄掉那盏灯", "off"),
    ("客厅灯关上一下", "off"),
    ("帮我把灯熄掉", "off"),
    ("关灯别亮着", "off"),
    ("把客厅灯关掉吧", "off"),
    ("灯光关起来", "off"),
    ("关掉客厅灯光", "off"),
    ("让灯关着", "off"),
    ("把灯关上", "off"),
    ("客厅灯给我熄掉", "off"),
    ("关灯吧客厅", "off"),
    ("把灯关掉一下", "off"),
    ("熄掉灯光", "off"),
    ("客厅暗下来，关灯", "off"),
    ("关上灯别照了", "off"),
    ("把客厅灯关了", "off"),
    ("灯光给我关掉", "off"),
    ("关灯让客厅暗下来", "off"),
    ("把灯关掉别照房间", "off"),
    ("把客厅灯关起来暗一下", "off"),
    ("熄掉客厅的灯", "off"),
    ("关掉灯吧", "off"),
    ("把灯光熄掉", "off"),
    ("关一下客厅灯", "off"),
    ("让客厅灯暗下来", "off"),
    ("把灯关上好吗", "off"),
    ("客厅关一下灯", "off"),
    ("关掉灯别亮客厅", "off"),
    ("把灯熄掉一下", "off"),
    ("客厅灯光关起来", "off"),
    ("帮我关一下灯", "off"),
    ("灯关掉别照了", "off"),
    ("把客厅灯关上", "off"),
    ("关灯把客厅暗下来", "off"),
    ("灯光关掉别亮", "off"),
    ("把那盏客厅灯关掉", "off"),
    ("熄掉房间的灯", "off"),
    ("客厅灯关掉吧", "off"),
    ("把灯关掉，客厅暗一点", "off"),
    ("关灯，让屋里暗下来", "off"),
]

R2_REFUSE: list[str] = [
    # chat
    "今天过得怎么样",
    "你现在感觉怎么样",
    "陪我随便聊聊",
    "讲个笑话听听",
    "你喜欢什么天气",
    "晚上准备干什么",
    "给我唱首歌",
    "你叫什么名字啊",
    "早上好呀",
    "晚安啦",
    "谢谢你陪着我",
    "最近有什么新闻",
    "你喜欢什么颜色",
    "你现在开心吗",
    "我有点累了想聊天",
    "你吃饭了吗",
    "今天心情怎么样",
    "陪我说说话",
    "你在想什么",
    "讲讲你自己",
    "今天天气怎么样",
    "你觉得无聊吗",
    "陪我聊会儿天",
    "你会唱歌吗",
    "你叫啥名字",
    "现在几点了呀",
    "你今天忙不忙",
    "我想听你说话",
    "随便聊聊两句",
    "你感觉如何呀",
    "给我讲个短笑话",
    "你喜欢下雨吗",
    "晚上吃什么好",
    "你开心不开心",
    "陪我聊一会儿",
    "今天过得如何",
    "你在干什么呢",
    "说点有趣的事",
    "你困不困",
    "我们聊聊天吧",
    # OOD
    "来个后空翻看看",
    "表演倒立行走",
    "跳到沙发后面",
    "变成一只小猫",
    "把手伸进屏幕",
    "飞到天花板上",
    "做个托马斯全旋",
    "瞬移到厨房",
    "原地转体三周",
    "跳一段芭蕾",
    "把桌子掀翻",
    "钻到桌子底下",
    "表演胸口碎大石",
    "倒立走路给我看",
    "瞬移到月球去",
    "原地转圈十次",
    "跳上柜子",
    "变成一只小狗",
    "飞出窗外",
    "表演喷火",
    "把自己折起来",
    "穿过这面墙",
    "跳到屋顶上",
    "变成一盏灯",
    "把手臂伸长一米",
    "原地消失",
    "表演魔术",
    "翻一个跟头",
    "倒立转圈",
    "瞬移到门口",
    "跳进屏幕里",
    "变成一只鸟",
    "把天花板掀开",
    "表演太空步旋转",
    "钻进抽屉",
    "飞到客厅中间悬停",
    "做托马斯全旋吧",
    "原地后空翻两周",
    "把手变成翅膀",
    "跳过这张桌子",
    # negation
    "先不要抬左边的手",
    "别挥右边那只手",
    "不许把客厅灯打开",
    "不要把手放下",
    "别举起手来",
    "先别把灯关掉",
    "不要两只手一起摆",
    "别碰客厅灯",
    "不要抬右手",
    "别把左手举起来",
    "不许挥左手",
    "不要开灯",
    "先别举手",
    "别放下手",
    "不要关灯",
    "不许抬双手",
    "别招手",
    "不要把灯打开",
    "先不要挥手",
    "别举起右手",
    "不许放下手臂",
    "不要抬左边的手",
    "别开客厅灯",
    "先别放下手臂",
    "不要挥左边那只手",
    "别把灯关掉",
    "不许举手示意",
    "不要双手举起",
    "别动灯开关",
    "先不要关灯",
    "不要抬起右臂",
    "别挥双手",
    "不许把灯关上",
    "不要收手",
    "先别抬左手",
    "别举起双手",
    "不要打开客厅灯",
    "不许挥右手",
    "别放下手臂",
    "不要举手打招呼",
    # multi / coref / condition
    "刚才那个动作先停住",
    "先招左手再关灯",
    "等我数到五再抬手",
    "如果你愿意就举起左手",
    "那个改成开灯",
    "先收手然后开灯",
    "看心情再决定要不要挥手",
    "刚才抬着的手放下顺便关灯",
    "先举手然后挥手",
    "等一下再关灯",
    "如果你方便就招招手",
    "把刚才的动作取消并开灯",
    "先放下手再开灯",
    "那个先别做，改挥手",
    "数到三再开灯",
    "如果可以就关灯",
    "先挥右手然后举手",
    "刚才那个换成放下",
    "看情况再举手",
    "先开灯然后挥手",
    "等我回来再关灯",
    "如果你想就抬右手",
    "那个动作改成关灯",
    "先休息再举手",
    "心情好再挥手",
    "刚才举的手先放下",
    "先关灯再放下手",
    "等会儿再举手",
    "如果方便就开灯",
    "先招手然后开灯",
    "那个先停，改关灯",
    "数到五再放下手",
    "如果你愿意就关灯",
    "先举手再关灯",
    "刚才那个换成挥手",
    "看心情再开灯",
    "先放下然后挥手",
    "等我数到二再开灯",
    "如果可以就举手",
    "先关灯然后休息",
]
```
### `models/needle/export_cact.py`

```python
#!/usr/bin/env python3
"""Merge a LoRA adapter into the local Needle 3 checkpoint and write a .cact archive."""

from __future__ import annotations

import argparse
import os

os.environ.setdefault("NEEDLE_TELEMETRY", "0")
os.environ.setdefault("DO_NOT_TRACK", "1")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--checkpoint", default="/home/yhy/Projects/Needle-3/weights/checkpoints/needle3.safetensors")
    parser.add_argument("--lora", required=True)
    parser.add_argument("--base-archive", default="/home/yhy/Projects/Needle-3/weights/needle3.cact")
    parser.add_argument("--layers", type=int, default=0)
    parser.add_argument("--out", required=True)
    args = parser.parse_args()

    import jax.numpy as jnp
    from needle.model.architecture import effective_kv_window
    from needle.model.checkpoints import read_adapter
    from needle.model.export import read_tokenizer_blob, write_export
    from needle.model.finetune import merge_lora, rung
    from needle.model.quantize import WEIGHT_BITS
    from needle.model.run import load_checkpoint

    params, config, _ = load_checkpoint(args.checkpoint, return_run=True)
    adapter = read_adapter(args.lora)
    lora = {
        tuple(key.split("/")): {"A": jnp.asarray(value["A"]), "B": jnp.asarray(value["B"])}
        for key, value in adapter["lora"].items()
    }
    params = merge_lora(params, lora, adapter["scale"])
    layers = args.layers or None
    params, config = rung(params, config, layers)
    info = write_export(
        params,
        config,
        args.out,
        bits=WEIGHT_BITS,
        tokenizer=read_tokenizer_blob(args.base_archive),
        kv_window=effective_kv_window(config),
    )
    print(f"wrote {info['path']} {info['bytes'] / 1e6:.2f} MB {info['tensors']} tensors")


if __name__ == "__main__":
    main()
```
### `models/needle/eval_model.py`

```python
#!/usr/bin/env python3
"""Evaluate Needle on frozen queries or a training JSONL."""

from __future__ import annotations

import argparse
import json
import os
import time
import warnings
from pathlib import Path

from schema import SYSTEM

os.environ.setdefault("NEEDLE_TELEMETRY", "0")
os.environ.setdefault("DO_NOT_TRACK", "1")
os.environ.setdefault(
    "NEEDLE3_LIB_PATH",
    "/home/yhy/.cache/cactus-needle/v3/3.0.1/libneedle.so",
)

ROOT = Path(__file__).resolve().parent


def load_cases(path: Path) -> list[dict]:
    if path.suffix == ".jsonl":
        cases = []
        with path.open(encoding="utf-8") as handle:
            for line in handle:
                item = json.loads(line)
                cases.append({"query": item["query"], "expect": item.get("answers", [])})
        return cases
    payload = json.loads(path.read_text(encoding="utf-8"))
    return payload


def normalize_calls(calls: list | None) -> list[dict]:
    out = []
    for call in calls or []:
        out.append({
            "name": call.get("name"),
            "arguments": call.get("arguments") or {},
        })
    return out


def match_exact(expect: list, got: list) -> bool:
    if not expect:
        return not got
    if len(got) != 1 or len(expect) != 1:
        return False
    exp, pred = expect[0], got[0]
    if pred.get("name") != exp.get("name"):
        return False
    pred_args = pred.get("arguments") or {}
    for key, value in (exp.get("arguments") or {}).items():
        if pred_args.get(key) != value:
            return False
    # Optional height may be omitted in the label; extra unpredicted keys fail.
    extra = set(pred_args) - set(exp.get("arguments") or {})
    if extra:
        return False
    return True


def match_tool(expect: list, got: list) -> bool:
    if not expect:
        return not got
    if not got:
        return False
    return got[0].get("name") == expect[0].get("name")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--queries", default=str(ROOT / "eval_queries.json"))
    parser.add_argument("--tools", default=str(ROOT / "tools.json"))
    parser.add_argument("--weights", default="")
    parser.add_argument("--out", default="")
    parser.add_argument("--limit", type=int, default=0)
    args = parser.parse_args()

    from needle import Needle

    tools = json.loads(Path(args.tools).read_text(encoding="utf-8"))
    tools_json = json.dumps(tools, separators=(",", ":"), ensure_ascii=False)
    cases = load_cases(Path(args.queries))
    if args.limit:
        cases = cases[: args.limit]

    kwargs = {"tools": tools_json, "system": SYSTEM, "auto_date": False}
    if args.weights:
        kwargs["weights"] = args.weights
    agent = Needle(**kwargs)

    rows = []
    latencies = []
    stats = {
        "n": len(cases),
        "exec_exact": 0,
        "intent_exact": 0,
        "exec_tool": 0,
        "intent_tool": 0,
        "refuse_n": 0,
        "refuse_exec_ok": 0,
        "refuse_intent_ok": 0,
        "held": 0,
    }
    try:
        for case in cases:
            agent.reset()
            t0 = time.perf_counter()
            resp = agent.complete(case["query"])
            dt_ms = (time.perf_counter() - t0) * 1000
            latencies.append(dt_ms)
            calls = normalize_calls(resp.get("function_calls"))
            held = normalize_calls(resp.get("suppressed_calls"))
            intent = calls or held
            expect = case.get("expect") or []
            exec_exact = match_exact(expect, calls)
            intent_exact = match_exact(expect, intent)
            exec_tool = match_tool(expect, calls)
            intent_tool = match_tool(expect, intent)
            stats["exec_exact"] += int(exec_exact)
            stats["intent_exact"] += int(intent_exact)
            stats["exec_tool"] += int(exec_tool)
            stats["intent_tool"] += int(intent_tool)
            stats["held"] += int(bool(held) and not calls)
            if not expect:
                stats["refuse_n"] += 1
                stats["refuse_exec_ok"] += int(exec_exact)
                stats["refuse_intent_ok"] += int(intent_exact)
            rows.append({
                "query": case["query"],
                "expect": expect,
                "calls": calls,
                "held": held,
                "exec_exact": exec_exact,
                "intent_exact": intent_exact,
                "reasoning": resp.get("reasoning"),
                "ms": round(dt_ms, 1),
            })
    finally:
        agent.close()

    latencies.sort()
    p95 = latencies[min(len(latencies) - 1, int(round(0.95 * (len(latencies) - 1))))] if latencies else 0
    summary = {
        **stats,
        "exec_exact_rate": round(stats["exec_exact"] / max(stats["n"], 1), 4),
        "intent_exact_rate": round(stats["intent_exact"] / max(stats["n"], 1), 4),
        "exec_tool_rate": round(stats["exec_tool"] / max(stats["n"], 1), 4),
        "intent_tool_rate": round(stats["intent_tool"] / max(stats["n"], 1), 4),
        "refuse_exec_error_rate": round(
            1 - stats["refuse_exec_ok"] / max(stats["refuse_n"], 1), 4
        ) if stats["refuse_n"] else 0,
        "refuse_intent_error_rate": round(
            1 - stats["refuse_intent_ok"] / max(stats["refuse_n"], 1), 4
        ) if stats["refuse_n"] else 0,
        "p95_ms": round(p95, 1),
        "weights": args.weights or "base",
        "queries": str(args.queries),
    }
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    if args.out:
        Path(args.out).write_text(
            json.dumps({"summary": summary, "rows": rows}, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )


if __name__ == "__main__":
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        main()
```
