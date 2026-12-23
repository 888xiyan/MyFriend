# Needle R5 / R6 验收报告

日期：2026-12-22

## 1. 结论

R4c 第 9 轮冻结集已经是 120/120，拒识可执行误触发 0/32。R5 要求只根据冻结集和少量现场说法的失败簇补数据。当前冻结集没有失败簇，因此本轮不回灌、不重训。

R6 用过关适配器做了引擎验收。默认全深度 `myfriend_20l.cact` **通过**：

- 冻结集可执行整句 120/120 = 100%，高于 90%
- 拒识可执行误触发 0/32
- 训练原句意图 1217/1233 = 98.7%，高于 98%
- 冻结集 P95 延迟 81.2 ms

8 层对照档 `myfriend_8l.cact` 已导出，但当前引擎无法稳定跑完中文评测：首句就出现乱码 reasoning，随后 worker 因 UTF-8 解码失败退出。8 层分数不能作为可用对照。12 层能跑完，但冻结集可执行只有 63/120，明显差于 20 层。

网关默认权重已从 R3 切到 R6 20 层。

## 2. R5

过关权重：`/var/tmp/needle-runs/r4c/myfriend_best.cact`。

冻结集 120 条全部可执行 exact match，没有可回灌的失败簇。方案写的是按冻结集和少量现场说法补 30–50 条，不改旧标签。在没有失败簇时再扩数据并重训，会离开当前过关点，所以停在 R4c 第 9 轮。

训练集仍有少量错句，例如 `我有点累了想聊天` 发出 `release_pose`。这些不在冻结集里，也不构成 R5 的冻结失败簇。训练原句意图 98.7%，已满足 R6 的 98% 线。

## 3. R6 导出

从 `/var/tmp/needle-runs/r4c/best_lora.safetensors` 合并官方底座后导出：

| 文件 | 深度 | 大小 |
| :--- | ---: | ---: |
| `/var/tmp/needle-runs/r6/myfriend_20l.cact` | 20 | 61 MB |
| `/var/tmp/needle-runs/r6/myfriend_8l.cact` | 8 | 27 MB |

20 层产物与 `/var/tmp/needle-runs/r4c/myfriend_best.cact` 相同。评测使用带 triggers 的 `models/needle/tools.json`，system 为 `locale: zh-CN; device: vrm; assistant: MyFriend`，每句先 `reset()`。

## 4. 验收分数

| 项目 | 20 层 | 8 层 | 门槛 | 20 层结果 |
| :--- | ---: | ---: | :--- | :--- |
| 冻结集可执行整句 | 120/120 = 100% | 未能完成评测 | ≥ 90% | 通过 |
| 冻结集整句意图 | 120/120 | 未能完成评测 | 记录 | 记录 |
| 拒识可执行误触发 | 0/32 | 未能完成评测 | 0 | 通过 |
| 训练原句意图 | 1217/1233 = 98.7% | 未测 | ≥ 98% | 通过 |
| 训练原句可执行 | 1192/1233 = 96.7% | 未测 | 记录 | 记录 |
| 冻结集 P95 | 81.2 ms | 未能完成评测 | 记录 | 记录 |
| 训练集 P95 | 80.7 ms | 未测 | 记录 | 记录 |

8 层失败记录在 `models/needle/metrics/r6_8l_frozen_engine.json`。同一套切片流程导出的官方底座 8 层可以完成 `举起左手`，说明引擎能加载 8 层；坏在这次 LoRA 合并后再切到 8 层的产物。12 层 LoRA 能跑完冻结集，可执行 63/120，意图 36/120，拒识意图 0/32。

指标文件：

- `models/needle/metrics/r6_20l_frozen_engine.json`
- `models/needle/metrics/r6_20l_train_engine.json`
- `models/needle/metrics/r6_8l_frozen_engine.json`
- `models/needle/metrics/r6_12l_frozen_engine.json`

## 5. 当前状态

- R5 因冻结集无失败簇而未重训。
- R6 默认 20 层验收通过。
- 8 层对照档不可用。
- 未提交，未推送。
- 网关默认权重已切到 `/var/tmp/needle-runs/r6/myfriend_20l.cact`。
