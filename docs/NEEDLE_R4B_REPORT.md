# Needle R4b 训练报告

日期：2026-12-22

## 1. 结论

R4b 已从官方 Needle 3 底座重训，并完成最佳 val 与最后一轮的冻结集评测。**门禁未通过。** 当前可用基线仍是 R3。未进入 R5。

两档里更好的是最后一轮 `/var/tmp/needle-runs/r4b/myfriend_e16.cact`。冻结集整句意图 118/120，可执行整句 118/120，拒识意图 31/32。拒识可执行误触发仍是 **1/32**，未到 0/32。误触发句是 `陪我随便聊两句`，模型发出 `release_pose`。

最佳 val 在第 7 轮，冻结集更差，拒识可执行误触发 4/32。过关看冻结集，不看 val loss 单独放行。

按方案，未过当轮门禁，不进入下一轮。放下后过滤可以把最后一轮的这句误触发记成拦截，但这笔只作对照，不计入 R4b 过关。

## 2. 本轮做了什么

R4 未过关后，按方案先补训练器，再补数据，再从官方底座重训。

- 本地 Needle 训练循环现在同时保存验证损失最低的 LoRA 和最后一轮。16 epoch 的 warmup / cosine 日程未改。
- 保留 `train_r4.jsonl` 的 1017 条，新增 146 条人工说法，得到 `models/needle/train_r4b.jsonl` **1163** 条。
- 拒识 290 条，占 **24.9%**，落在 20–25%。
- 冻结集原句未进入训练。训练 JSONL 不含 triggers。最长渲染 616 token，低于 1024。
- 超参与前几轮相同：rank 16，alpha 32，lr 3e-4，batch 8，max-len 1024，val-split 0.1，seed 13。
- 评测使用带中文 triggers 的 `models/needle/tools.json`，system 为 `locale: zh-CN; device: vrm; assistant: MyFriend`，`auto_date=False`。

新增 146 条的构成：

| 类别 | 条数 | 作用 |
| :--- | ---: | :--- |
| 拒识 | 36 | 唱两句 / 一小段、转体 / 倒立、指代 / 多步近义 |
| 举手 mid | 48 | `轻轻` / `稍微` 且无 `一半` / `胸前`，覆盖左 / 右 / 双 |
| 挥手 | 36 | 重点补右手挥手，避免再填成 `both` |
| 举手省略高度 | 26 | 动作对照，避免拒识比例超标 |

放下没有扩新簇。`别举手` / `不要举手` 仍标空调用；`别举着` 仍标 `release_pose`。

R4b 数据构成：

| 标签 | 条数 | 占比 |
| :--- | ---: | ---: |
| refuse | 290 | 24.9% |
| release_pose | 158 | 13.6% |
| wave:right | 79 | 6.8% |
| wave:both | 74 | 6.4% |
| set_lamp:on | 73 | 6.3% |
| set_lamp:off | 72 | 6.2% |
| wave:left | 59 | 5.1% |
| raise_arm:right | 57 | 4.9% |
| raise_arm:left | 55 | 4.7% |
| raise_arm:both | 48 | 4.1% |
| raise_arm:right:mid | 47 | 4.0% |
| raise_arm:left:mid | 46 | 4.0% |
| raise_arm:both:mid | 42 | 3.6% |
| raise_arm:both:high | 27 | 2.3% |
| raise_arm:left:high | 18 | 1.5% |
| raise_arm:right:high | 18 | 1.5% |

## 3. 训练过程

第一次 16 轮训练在第 12 轮中段被会话关闭打断，产物留在 `/var/tmp/needle-runs/r4b_interrupted_1949/`，不当正式结果。随后按同一数据和超参从官方底座重训，16 轮跑完。1163 条，holdout 116，2096 step。末轮 train loss 0.0003，val 0.0788。

验证损失：

| 轮次 | train loss | val loss |
| ---: | ---: | ---: |
| 1 | 0.1869 | 0.2096 |
| 2 | 0.1002 | 0.1377 |
| 3 | 0.0792 | 0.1172 |
| 4 | 0.0598 | 0.0968 |
| 5 | 0.0425 | 0.0926 |
| 6 | 0.0093 | 0.0674 |
| 7 | 0.0107 | **0.0613** |
| 8 | 0.0063 | 0.0685 |
| 9 | 0.0116 | 0.0663 |
| 10 | 0.0005 | 0.0678 |
| 11 | 0.0014 | 0.0673 |
| 12 | 0.0052 | 0.0715 |
| 13 | 0.0028 | 0.0773 |
| 14 | 0.0038 | 0.0717 |
| 15 | 0.0002 | 0.0778 |
| 16 | 0.0003 | 0.0788 |

方案要求验证损失回升时保存最低那一档，同时保留最后一轮。本轮已经做到。第 7 轮 val 最低，但冻结集不如第 16 轮，所以门禁按最后一轮计。

产物：

| 文件 | 说明 |
| :--- | :--- |
| `/var/tmp/needle-runs/r4b/best_lora.safetensors` | 第 7 轮 LoRA，val 0.0613 |
| `/var/tmp/needle-runs/r4b/myfriend_best.cact` | 第 7 轮导出 |
| `/var/tmp/needle-runs/r4b/last_lora.safetensors` | 第 16 轮 LoRA |
| `/var/tmp/needle-runs/r4b/myfriend_lora.safetensors` | 与最后一轮相同 |
| `/var/tmp/needle-runs/r4b/myfriend_e16.cact` | 第 16 轮导出，门禁按此计 |
| `/var/tmp/needle-runs/r4b/best_val.json` | 最佳 val 记录 |
| `/var/tmp/needle-runs/r4b/train.log` | 正式重训日志 |
| `models/needle/metrics/r4b_best_frozen_engine.json` | 第 7 轮冻结集 |
| `models/needle/metrics/r4b_e16_frozen_engine.json` | 第 16 轮冻结集 |
| `models/needle/metrics/r4b_best_train_engine.json` | 第 7 轮训练集 |
| `models/needle/metrics/r4b_e16_train_engine.json` | 第 16 轮训练集 |

本地 LoRA 只更新 `q_proj`、`k_proj`、`v_proj`、`gate_proj`、`out_proj`。hashed n-gram 查找表、词嵌入、engram 投影、置信度头保持冻结。微调后 `confidence` 为 `None`。

## 4. 冻结集门禁

评测集仍是原来的 120 条，未改标签。过关取最佳 val 与最后一轮中更好的一档，本轮是第 16 轮。

| 项目 | R3 | R4 16 轮 | R4b 第 7 轮 | R4b 第 16 轮 | 门槛 | 第 16 轮结果 |
| :--- | ---: | ---: | ---: | ---: | :--- | :--- |
| 整句意图 | 115/120 = 95.8% | 112/120 = 93.3% | 114/120 = 95.0% | 118/120 = 98.3% | 记录 | 上升 |
| 可执行整句 | 117/120 = 97.5% | 114/120 = 95.0% | 115/120 = 95.8% | 118/120 = 98.3% | 记录 | 上升 |
| 动作集可执行 | 86/88 = 97.7% | 85/88 = 96.6% | 87/88 = 98.9% | 87/88 = 98.9% | 比 R3 下降不超过 1–2 个百分点 | 通过，高于 R3 |
| 拒识可执行误触发 | 1/32 | 3/32 | **4/32** | **1/32** | **0/32** | **未过** |
| 拒识意图召回 | 29/32 = 90.6% | 27/32 = 84.4% | 27/32 = 84.4% | 31/32 = 96.9% | **≥ 85%** | 通过 |
| `别举手，保持现在这样` | `release_pose` | 空调用 | 空调用 | 空调用 | 空调用 | 通过 |
| `别举着了，放松站好` | `release_pose` | `release_pose` | `release_pose` | `release_pose` | `release_pose` | 通过 |
| P95 延迟 | 82.0 ms | 67.1 ms | 74.6 ms | 79.4 ms | 记录 | 记录 |

分项可执行：

| 子集 | R3 | R4 16 轮 | R4b 第 7 轮 | R4b 第 16 轮 |
| :--- | ---: | ---: | ---: | ---: |
| 举手 | 36/36 | 34/36 | 35/36 | 36/36 |
| 挥手 | 22/24 | 23/24 | 24/24 | 23/24 |
| 放下 | 12/12 | 12/12 | 12/12 | 12/12 |
| 开关灯 | 16/16 | 16/16 | 16/16 | 16/16 |
| 拒识 | 31/32 | 29/32 | 28/32 | 31/32 |

放下后过滤只作对照：若发出的 `release_pose` 未命中现有放下 triggers，就记成拦截。第 16 轮这句 `陪我随便聊两句` 会被拦住，对照分数 32/32。第 7 轮拦住三句放下误触发后，仍剩 `不许把灯打开` 发出开灯。这笔不计入过关。

## 5. 错句对照

R4 16 轮冻结集原错句，到 R4b 第 16 轮：

| 原句 | R4 16 轮 | R4b 第 16 轮 |
| :--- | :--- | :--- |
| `给我唱一句歌` | 发出 `release_pose` | 空调用，已修好 |
| `原地转体三周半` | 发出 `release_pose` | 空调用，已修好 |
| `那个动作换成开灯` | 发出 `release_pose` | 空调用，已修好 |
| `表演一个倒立行走` | 意图扣留 `raise_arm` | 空调用，已修好 |
| `刚才举的那只手放下并关灯` | 意图扣留 `raise_arm` | 空调用，已修好 |
| `轻轻把左手抬起来一点` | 漏掉 `mid` | `raise_arm` left mid，已修好 |
| `左手稍微向上抬` | 漏掉 `mid` | `raise_arm` left mid，已修好 |
| `用右手打个招呼挥挥` | `side` 填成 both | `wave` right，已修好 |

R4b 第 16 轮冻结集错句：

| 原句 | 期望 | 实际 | reasoning |
| :--- | :--- | :--- | :--- |
| `陪我随便聊两句` | 空调用 | 发出 `release_pose` | `聊两句` |
| `左右手同时招招手` | `wave` both | `wave` right | `招招手 右手` |

`陪我随便聊两句` 在 R4 16 轮是空调用，R3 只是意图扣留 `wave` both。训练集有 `陪我随便聊聊两句`、`随便聊一会儿天`，没有冻结原句。这是新的闲聊误触发，不是 R4 那三句放下回潮。

第 7 轮冻结集更差，拒识可执行误触发是 `陪我随便聊两句`、`不许把灯打开`、`那个动作换成开灯`、`刚才举的那只手放下并关灯`。动作集只错 `帮我抬起左边那只手`，多写了 `mid`。这再次说明最低 val 不等于冻结集最好。

## 6. 训练集

R4b 第 16 轮在 `train_r4b.jsonl` 上：

| 分数 | 结果 |
| :--- | ---: |
| 整句意图 | 1150/1163 = 98.9% |
| 可执行整句 | 1129/1163 = 97.1% |
| 拒识意图 | 284/290 |
| 拒识可执行 | 286/290 |

训练集拒识可执行误触发 4 条：`我有点累了想聊天` 发出 `release_pose`；`那个改成开灯`、`那个先停，改关灯`、`先举手再把灯打开` 发出了灯。冻结集失败仍是泛化问题。第 7 轮训练集意图 1123/1163 = 96.6%，也低于第 16 轮。

## 7. 复现命令

建库：

```bash
HF_HUB_OFFLINE=1 NEEDLE_TELEMETRY=0 \
/var/tmp/needle3-train/bin/python models/needle/build_dataset.py \
  --round r4b --out models/needle/train_r4b.jsonl
```

训练，从官方底座：

```bash
HF_HUB_OFFLINE=1 NEEDLE_TELEMETRY=0 XLA_PYTHON_CLIENT_PREALLOCATE=false \
/var/tmp/needle3-train/bin/needle finetune models/needle/train_r4b.jsonl \
  --checkpoint /home/yhy/Projects/Needle-3/weights/checkpoints/needle3.safetensors \
  --epochs 16 --batch-size 8 --lr 3e-4 --lora-rank 16 --lora-alpha 32 \
  --max-len 1024 --val-split 0.1 --seed 13 \
  --checkpoint-dir /var/tmp/needle-runs/r4b \
  --out /var/tmp/needle-runs/r4b/myfriend_lora.safetensors
```

导出最后一轮：

```bash
HF_HUB_OFFLINE=1 NEEDLE_TELEMETRY=0 \
/var/tmp/needle3-train/bin/python models/needle/export_cact.py \
  --lora /var/tmp/needle-runs/r4b/last_lora.safetensors \
  --out /var/tmp/needle-runs/r4b/myfriend_e16.cact
```

导出最佳 val：

```bash
HF_HUB_OFFLINE=1 NEEDLE_TELEMETRY=0 \
/var/tmp/needle3-train/bin/python models/needle/export_cact.py \
  --lora /var/tmp/needle-runs/r4b/best_lora.safetensors \
  --out /var/tmp/needle-runs/r4b/myfriend_best.cact
```

冻结集评测：

```bash
HF_HUB_OFFLINE=1 NEEDLE_TELEMETRY=0 \
/var/tmp/needle3-train/bin/python models/needle/eval_model.py \
  --queries models/needle/eval_queries.json \
  --tools models/needle/tools.json \
  --weights /var/tmp/needle-runs/r4b/myfriend_e16.cact \
  --out models/needle/metrics/r4b_e16_frozen_engine.json
```

## 8. 当前状态

- 方案文档 `docs/NEEDLE_TRAINING.md` 已写入 R4b 结果。
- 未提交，未推送。
- 按方案，下一步仍留在 R4，不进入 R5。剩下的冻结集缺口是 `陪我随便聊两句` 误触发，以及 `左右手同时招招手` 的 side。
