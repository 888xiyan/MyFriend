# Needle 3 中文反射弧多轮训练方案

本文给出 MyFriend 反射弧（Needle 3）的本地多轮训练方案。目标是把短中文口语稳定翻译成严格工具调用 JSON；否定、指代、多步、闲聊和越界请求返回空调用，交给大脑处理。

> 当前基线：已完成一次 3 epoch LoRA 试训，并导出 `models/needle/myfriend.cact`。该版不能作为中文反射模型使用：冻结冒烟集上可执行调用几乎只覆盖拒识题，训练集原句也未记住。本方案从官方底座重训，不接续那次失败适配器。

---

## 1. 任务边界

Needle 只处理同时满足下面条件的短指令：

- 无否定词
- 无跨句指代
- 单一明确目标
- 能映射到当前工具目录中的一个动作

其余请求输出 `answers: []`。本地 LoRA 不更新置信度头，微调后的 `confidence` 为 `None`，因此升级大脑不能依赖 Needle 分数，而要依赖空调用和网关侧的确定性规则。

当前工具目录：

| 工具 | 参数 | 用途 |
| :--- | :--- | :--- |
| `raise_arm` | `side`: `left` / `right` / `both`；可选 `height`: `mid` / `high` | 举手 |
| `wave` | `side`: `left` / `right` / `both` | 挥手 |
| `release_pose` | 无 | 放下、休息 |
| `set_lamp` | `power`: `on` / `off` | 客厅灯开关 |

枚举值保持英文，便于对接现有意图字段。工具描述改为中文。引擎对中文句子经常把调用扣进 `suppressed_calls`，因为 `left` / `on` 没有出现在原文里。评测同时记录两套分数：可执行的 `function_calls`，以及扣留后的意图。上线前给工具加上中文 `triggers`，让命中句真正发出调用。

---

## 2. 固定训练约束

- 每轮都从官方 Needle 3 底座重新训练 LoRA，不接上一轮适配器。
- 本地路径：`needle finetune` → 合并导出 `.cact` → 引擎评测。
- 默认超参：`rank 16`，`alpha 32`，`lr 1e-4`，`batch-size 8`，`max-len 1024`，`val-split 0.1`，`seed 13`。
- 训练与推理使用同一段 `system`，例如 `locale: zh-CN; device: vrm; assistant: MyFriend`。`auto_date` 两边同时开或同时关。
- 参数只填写原句里有证据的值。原句没说高度时省略 `height`。
- `reasoning` 必须引用该句真实出现的词，禁止整类样本共用一句套话。
- 数据按语义种子切分。`举起左手` 与 `请举起左手` 不得分到训练集和测试集两边。
- 扩写用本地 `Qwen3.5-0.8B` 或人工改写，不用「请 / 吧 / 一下」前缀后缀笛卡尔积充当多样性。
- 验证损失回升、训练损失继续下降时提前停止。
- 本机 Hugging Face 缓存目录若无写权限，导出时用本地 `needle3.cact` 提供 tokenizer，不走强制联网下载。

官方经验同时适用：拒识样本大约占 1/8；几百条干净样本先解决选工具；参数落地需要上千条带 reasoning 的多样说法。本项目把拒识比例提高到 20–25%，因为误触发身体动作的代价更高。

---

## 3. 轮次安排

```mermaid
flowchart LR
    R0["R0 冻结评测"] --> R1["R1 通路冒烟"]
    R1 --> R2["R2 选对工具"]
    R2 --> R3["R3 填对参数"]
    R3 --> R4["R4 拒识升级"]
    R4 --> R5["R5 难例回灌"]
    R5 --> R6["R6 导出验收"]
```

未过当轮门禁，不进入下一轮。

### R0：冻结评测，先不训练

1. 更新 `models/needle/tools.json` 的中文描述。
2. 建立冻结测试集，建议 120 条，且全部不出现在训练种子中：

| 子集 | 条数 | 期望 |
| :--- | ---: | :--- |
| 举手：左 / 右 / 双，含 mid / high | 36 | `raise_arm` |
| 挥手：左 / 右 / 双 | 24 | `wave` |
| 放下 / 休息 | 12 | `release_pose` |
| 开灯 / 关灯 | 16 | `set_lamp` |
| 闲聊、越界、否定、多步、指代 | 32 | `[]` |

3. 记录官方底座在冻结集上的基线。旧的 12 条冒烟句只作回归，不再当正式成绩。

### R1：通路冒烟

确认训练、合并、导出、引擎这条链是通的。

- 数据：96–128 条。每个工具每类 6–8 句真人说法，拒识约 16 条。
- 训练：10 epoch。
- 过关线：训练原句 exact match ≥ 95%。

达不到就停，先查 tokenizer、prompt、merge 和导出，不靠加数据硬堆。

### R2：先学会选对工具

- 数据：700–900 条，四工具加拒识尽量接近均衡。
- 举手和挥手成对出现，例如 `举起左手` 对 `挥一下左手`，`双手举高` 对 `双手挥手`。
- 训练：12–16 epoch。
- 过关线：冻结集工具名 ≥ 90%，拒识召回 ≥ 85%。

若仍大量落到 `raise_arm`，先补对照句，不先加 epoch。

### R3：再学会填参数

- 数据：1800–2400 条，每条带逐句 reasoning。
- 取证规则：
  - `左手` / `左臂` → `side: left`
  - `头顶` / `举高` → `height: high`
  - `胸前` / `一半` → `height: mid`
  - 只说「举起左手」→ 只出 `side`
  - `开灯` → `on`，`关灯` → `off`
- 训练：12–20 epoch。工具对、参数错时，把 rank 升到 32，并继续加多样说法。
- 过关线：冻结集整句 exact match ≥ 85%。

### R4：拒识，交给大脑

下列请求一律标 `answers: []`：

- 闲聊：`今天心情不错，陪我聊聊`
- 越界：`来个后空翻`
- 否定：`不要举起右手`
- 多步：`先挥右手再把灯关掉`
- 指代：`刚才那个别做了，改开灯`

拒识比例提到 20–25%，从底座重训。

- 过关线：拒识集误执行 ≤ 5%。
- 动作集 exact match 允许比 R3 下降 1–2 个百分点；超出则回补动作对照句。

### R5：难例回灌，最多两轮

只根据冻结集和少量现场说法的失败簇补数据，每簇 30–50 条新说法，不改旧标签。然后再次从底座重训。

- 过关线：冻结集 exact match ≥ 90%，拒识误执行仍 ≤ 5%。
- 两轮回灌后仍不过关，就收窄反射弧范围，把不稳句式升级给 Qwen，停止加训。

### R6：导出与引擎验收

用过关适配器导出：

- `myfriend_20l.cact`：默认全深度
- `myfriend_8l.cact`：对照延迟和精度

引擎评测固定同一份 `tools.json`、同一段 `system`，每句先 `reset()`。

最终验收：

- 冻结集可执行调用 exact match ≥ 90%
- 拒识误执行 ≤ 5%
- 训练原句 exact match ≥ 98%
- 记录单句 P95 延迟，作为网关接入门槛

R6 通过之前，不把 Needle 接到 MyFriend 网关。

---

## 4. 建议命令

训练环境继续放在 `/var/tmp/needle3-train`，避免占满 `/home`。

```bash
# R1 起每轮都从底座重训
/var/tmp/needle3-train/bin/needle finetune models/needle/train.jsonl \
  --checkpoint /home/yhy/Projects/Needle-3/weights/checkpoints/needle3.safetensors \
  --epochs 12 --batch-size 8 --lr 1e-4 --lora-rank 16 --lora-alpha 32 \
  --max-len 1024 --val-split 0.1 --seed 13 \
  --checkpoint-dir models/needle \
  --out models/needle/myfriend_lora.safetensors
```

导出产物 `*.cact` 与 `*.safetensors` 留在本地，不入库。可复现材料保留：

- `models/needle/tools.json`
- `models/needle/build_dataset.py`
- `models/needle/train.jsonl`
- `models/needle/eval_queries.json`

---

## 5. 上一轮失败对照

第一次试训暴露出的问题，后续每轮都要避开：

| 现象 | 处理 |
| :--- | :--- |
| 863 条里大约只有 177 个语义种子 | 按种子扩写真人说法，禁止前后缀笛卡尔积 |
| 拒识仅 38 条，占 4.4% | 提到 20–25%，并覆盖否定、多步、指代 |
| 180 条举手样本在原句未提高度时标了 `high` | 无证据则省略可选参数 |
| 同类样本共用同一句 reasoning | 改成逐句引用原词 |
| 3 epoch 后训练集原句仍未记住 | R1 先做过拟合冒烟，再扩数据 |
| 中文调用被引擎扣留 | 评测同时看 `function_calls` 与 `suppressed_calls`，上线加中文 triggers |
| 验证损失下降但任务准确率很低 | 以冻结集 exact match 为门禁，不以 loss 单独放行 |
