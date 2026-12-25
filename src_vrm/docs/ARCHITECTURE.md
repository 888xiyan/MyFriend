# MyFriend 项目详细设计文档

本文档完整阐述 MyFriend 的核心设计思想、0.8B 语言模型双槽位契约、三层身体控制分工、六层工程架构、20Hz 数学求解管线与代码模块映射。

---

## 1. 设计理念

在本地算力受限的场景下，直接让小参数语言模型预测 3D 骨骼四元数或逐帧轨迹往往面临两个致命问题：

1. **数值不稳定与幻觉**：LLM 对 SO(3) 旋转空间与关节生理限位没有几何约束能力，容易产生抖动、反关节或穿帮。
2. **吞吐与延迟冲突**：动作指令需要低温、确定性、低延迟；而闲聊回复需要自然情绪与多轮上下文。

MyFriend 采用**语义—决策—轨迹—求解彻底解耦**的架构：

- **LLM（0.8B）只做语义翻译与对话**，完全不碰任何四元数或轨迹帧。
- **微型决策模型（百级~万级参数）只做离散选择**（挑片段 ID、状态与朝向），不直接生成关节姿态。
- **二进制轨迹库（`.bin`）提供真实、自然的人形运动数据**。
- **纯数学 20Hz 管线**负责接缝衰减、轨道融合、支撑脚与限位约束求解以及临界阻尼平滑，确保每一帧输出都经过硬验收。

---

## 2. 0.8B 语言模型（Qwen3.5-0.8B）的输入与输出

本地通过 `llama-server --parallel 2` 启动 `Qwen3.5-0.8B`，物理隔离出两个独立的 KV Cache 槽位。两个槽位互不污染前缀缓存，且输出均受严格 JSON Schema 约束。

### 2.1 Slot 0：动作意图规划（每条消息必经）

- **代码位置**：[src/semantic/prompts.mjs](../src/semantic/prompts.mjs)、[src/semantic/schemas.mjs](../src/semantic/schemas.mjs)、[src/semantic/llm_client.mjs](../src/semantic/llm_client.mjs)
- **输入构成**：
  1. 系统提示（明确禁止输出任何四元数、角度或轨迹帧）
  2. 部位扩写规则（例如“双手”拆分为 `left` + `right`，“举过头顶”归一化为 `向上举过头部`）
  3. 25+ 组中文 few-shot 示例（缓存于 Slot 0 KV Cache）
  4. 最近 4 条对话历史（裁剪上限 ≤ 1200 字）
  5. 当前用户消息
- **采样参数**：低温 `temperature = 0.1`、固定 `seed = 13`，保证相同指令高复现性。
- **输出严格 JSON Schema**：
  - `operation`：`command` | `release` | `chat` | `unsupported`
  - `base`：`{ switchBase: boolean, intensity: 0..1, rest: boolean }`（是否切底座、强度、是否休息）
  - `intents[]`：最多 4 条，每条含 `part`、`side`、`action`、`height`、`amplitude`、`speed`、`hold`、`delay`
- **编译映射**：经 [src/semantic/action_registry.mjs](../src/semantic/action_registry.mjs) 的规则映射表编译为标准动作键（如 `left-向上举过头部`、`right-挥手`）。不在白名单中的动作会被网关防火墙过滤。

### 2.2 Slot 1：对话与表情（仅 `chat` 或主动搭话触发）

- **调用条件**：只有当 Slot 0 判定 `operation === "chat"` 或系统主动搭话时才调用 Slot 1。**在 `command` / `release` / `unsupported` 模式下根本不调用 Slot 1**。
- **输入构成**：
  1. 独立角色人设提示
  2. 9 组中文示例（缓存于 Slot 1 KV Cache）
  3. 与 Slot 0 相同的裁剪对话历史（最近 4 条，≤ 1200 字）
  4. 当前用户文本
- **输出严格 JSON Schema**：
  - `reply`：中文回复文本
  - `expression`：13 种情绪枚举之一（`neutral` / `happy` / `excited` / `gentle` / `shy` / `surprised` / `confused` / `thinking` / `sad` / `worried` / `annoyed` / `sleepy` / `proud`）
  - `gesture`：`none` | `left_wave` | `right_wave`
  - `engagement`：`short`（短回应） | `continuous`（持续交流）

---

## 3. 底座真正控制身体的三层分工

```mermaid
flowchart LR
    A["微型决策模型 (只挑离散 ID / 朝向)"] --> B["二进制轨迹库 (.bin 查表采样)"]
    B --> C["20Hz 数学/优化管线 (混合 / 求解 / 滤波 / 硬验收)"]
    C --> D["@pixiv/three-vrm 渲染 (53 骨四元数 + 根位移 + 13 表情)"]
```

### 3.1 第一层：微型决策模型（只挑离散 ID 和朝向，不生成关节姿态）

| 模型 | 参考权重路径 | 结构与参数规模 | 输入特征 | 输出与后处理 | 对应源码 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 底座原型转移模型 | `models/body/` | 1 层 MLP，**28,080** 参数（`97 → 192 → 48`） | 过去 2 个原型 token 的 one-hot（97 维） | 48 个动作原型概率，乘以接缝角距惩罚和防重复系数后随机抽取下一个 token | [body_transition.mjs](../src/decision/body_transition.mjs) |
| 自发朝向模型 | `direction.json` | 岭回归，**205** 参数 | 前后 token、当前 yaw 与历史角速度 | 每 `0.25s` 输出目标朝向 `(sin, cos)` 和相对角速度，积分带动 `hips` 慢慢转身 | [heading_model.mjs](../src/decision/heading_model.mjs) |
| 底座行为策略 | `models/control/base.json` | 1 层 MLP，**1,103** 参数（`18 → 32 → 15`） | 上次状态 one-hot + 是否休息 / 说话 / 活动强度（18 维，**不吃姿态**） | 15 个状态概率：`0=chat 连续底座` / `1..13=13 段待机` / `14=activity` | [base_policy.mjs](../src/decision/base_policy.mjs) |
| 局部技能与周期选择器 | `policy/`、`expert.json`、`wave.json`、`timing.json` | 小型 MLP，各 **3.9k – 15k** 参数 | 意图编码器输出的 **24 维定长意图向量** + 21 个主干关节当前姿态与角速度（126 维） | 仅在对应动作类内取 `argmax`，选出最顺手的预录片段 ID 和重复周期数 `[1, 2, 3, 4]` | [intent_encoder.mjs](../src/decision/intent_encoder.mjs)、[skill_selector.mjs](../src/decision/skill_selector.mjs) |
| AR(4) 角速度自回归先验 | — | AR(4)，**905** 参数 | 最近 4 步角速度历史 | 在低置信度时提供平滑角速度先验 | [ar4_prior.mjs](../src/decision/ar4_prior.mjs) |

### 3.1.1 意图编码器（方案一：确定性拼装，24 维）

位于 [src/decision/intent_encoder.mjs](../src/decision/intent_encoder.mjs)，负责在零训练条件下将防火墙清洗后的 Slot 0/1 字段确定性编码为 `Float32Array(24)`：

| 下标 | 维度 | 字段 | 编码方式 |
| :--- | :--- | :--- | :--- |
| `[0..3]` | 4 | `part` | one-hot：`[arm, head, torso, body]` |
| `[4..6]` | 3 | `side` | one-hot：`[left, right, center]` |
| `[7..10]` | 4 | `action` | one-hot：`ALLOWED_ACTION_KEYS` 前 4 槽 |
| `[11..13]` | 3 | `height` | one-hot：`[low, mid, high]` |
| `[14..15]` | 2 | `expression` | **Valence-Arousal（VA）二维连续坐标** ∈ `[-1, 1]` |
| `[16..19]` | 4 | `amplitude / speed / hold / delay` | 线性归一化至 `[0, 1]`（缺失填默认值） |
| `[20..23]` | 4 | 存在标志位 `mask` | `0 / 1`，区分“未传字段”与“显式零值” |

> 后续 **方案二（`texts.bin` 语义查表拼接）** 与 **方案三（轻量投影网络）** 的演进规划见 [docs/plane.md](./plane.md)。

### 3.2 第二层：真正提供关节数据的轨迹库（`.bin` 查表）

- **底座 `codes.bin`**：`48 段 × 80 帧 × 178 维`（53 骨旋转矢量 + 根位移/辅助通道）。
- **待机 `idle.bin`**：`13 段`待机循环动作。
- **局部动作 `trajectories/*.bin`**：经骨架哈希、采样率与骨骼掩码校验的独立轨道。
- **接缝与融合**：
  - 底座片段切换瞬间，记录旧姿态相对新起点的切空间残差，使用**三次 Hermite 衰减核**在若干帧内平滑消解跳变。
  - 局部动作轨道使用**五次平滑缓动包络（C2 连续）**并按起止角距自适应淡入/淡出帧数，对掩码内骨骼执行四元数 `slerp` 融合。
- **对应源码**：[src/assets/trajectory_store.mjs](../src/assets/trajectory_store.mjs)、[src/motion/blending.mjs](../src/motion/blending.mjs)

### 3.3 第三层：写入 VRM 的 20Hz 数学/优化管线

对应设计中的 `motion/v9/controller.mjs`，本项目实现于 [src/motion/controller.mjs](../src/motion/controller.mjs)，每 `50ms`（20Hz）严格按顺序执行：

1. **底座采样与残差衰减**：查表采样 53 骨目标姿态并应用三次 Hermite 接缝残差。
2. **局部轨道融合**：对激活的局部动作按五次缓动包络进行四元数 `slerp` 融合。
3. **自发朝向叠加**：每 `0.25s`（5 帧）调用岭回归朝向模型与 AR(4) 先验，积分更新 `hips yaw`。
4. **支撑脚接触检测 + 带约束非线性最小二乘求解**（[fk.mjs](../src/motion/fk.mjs)、[constraints.mjs](../src/motion/constraints.mjs)）：
   - 用 53 骨静息骨长做前向运动学，计算左右脚底世界坐标、离地高度与水平滑移，再据此判定支撑接触与根部高度误差。
   - 阻尼最小二乘优化根位移与核心关节旋转增量（最多 **4 轮求解**）。
   - 若违背硬约束，执行最多 **8 轮恢复回缩**；仍失败则**回退并保留上一帧可行姿态**，绝不将穿帮帧交给渲染层。
5. **四元数局部切空间临界阻尼平滑**（[smoother.mjs](../src/motion/smoother.mjs)）：
   - 在切空间 `log(cur^-1 * target)` 上做解析临界阻尼弹簧步进。
   - 差异化自然频率：躯干/下肢 **`0.85 ~ 1.6 Hz`**（稳重防晃），手臂 **`0.9 ~ 4.5 Hz`**（灵敏无过冲）。
6. **硬验收与输出**：校验单位四元数、根高度范围与关节生理限位，连同 13 种情绪权重表一并输出给渲染层写入 `@pixiv/three-vrm`。

---

## 4. 六层工程架构详解

| 层级 | 名称 | 核心职责 | 目录 |
| :--- | :--- | :--- | :--- |
| 第 1 层 | **交互与呈现层**（UI / 渲染 / 遥测） | 输入框、对话气泡、快捷按钮、Three.js + `@pixiv/three-vrm` 渲染及 `10Hz / 15s` 滑窗曲线看板。纯粹的“哑终端”，只负责发请求和画结果。 | [src/presentation/](../src/presentation/) |
| 第 2 层 | **网关与编排层**（本地服务 / 防火墙） | HTTP 接口、LLM 进程生命周期（预热 / 保活 / 空闲释放）、指令排队与抢占中断、动作注册表白名单与数值边界钳位。隔开不稳定 AI 输出与确定性引擎的“保险丝”。 | [src/gateway/](../src/gateway/) |
| 第 3 层 | **语义与对话层**（0.8B LLM） | 双槽位隔离：Slot 0 将中文转为严格 JSON 意图；Slot 1 仅闲聊时输出回复文本、13 种情绪枚举与挥手开关。完全不碰骨骼数值。 | [src/semantic/](../src/semantic/) |
| 第 4 层 | **动作决策层**（微型 MLP / 状态机） | “小脑选招”：根据状态、历史动作与 126 维关节特征，输出离散片段 ID、底座状态概率、目标转身朝向与重复周期 `[1..4]`。 | [src/decision/](../src/decision/) |
| 第 5 层 | **资产与协议层**（`.bin` 轨迹库 / 元数据） | 统一 `20Hz / 53 骨` 协议常量、二进制轨迹、JSON 元数据（起止帧、骨骼掩码、骨架哈希校验、表情通道映射表）。 | [src/assets/](../src/assets/) |
| 第 6 层 | **姿态混合与求解层**（纯数学 / IK / 滤波） | 五次平滑包络、`slerp` 多轨道混合、三次 Hermite 接缝衰减、支撑脚/骨长/限位约束求解、临界阻尼平滑，输出最终帧交回第 1 层。 | [src/motion/](../src/motion/) |

---

## 5. 本地网关 HTTP 接口

默认由 `AvatarGateway.startServer({ host: '127.0.0.1', port: 8769 })` 暴露（已与演示页 `http://127.0.0.1:8769/api/message` 统一）：

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `GET` | `/api/health` | 返回服务状态、当前 `planner`、Needle 就绪信息、llama-server 健康探测、规则兜底开关、动作资产模式（`assetMode`: `real` / `fallback`）、决策权重模式（`weightsMode`: `real` / `fallback`）、生命周期（`cold` / `warming` / `ready` / `released`）以及 Slot 0/1 延迟与 KV Cache 指标。 |
| `GET` | `/api/state` | 返回当前情绪、指令队列深度、`10Hz / 15s` 滑窗遥测快照，以及 `assetMode` / `weightsMode`。 |
| `POST` | `/api/message` | 统一消息入口，请求体 `{ text, interrupt?, planner?, connectLlm?, current_state?, active_intents? }`（兼容旧字段 `message`）。默认 `planner=needle`：短指令由 Needle 编译成动作意图；空调用且 `connectLlm !== false` 时升级 Slot 0，仅 `chat` 再调 Slot 1。`planner=llm` 保持原来的双槽位链路。返回 `{ ok, operation, base, intents, actions, slot0Source, slot1Called, expression, gesture, engagement, reply? }`。 |
| `POST` | `/api/release` | 中断当前队列与局部动作，回到自然底座并重置情绪为 `neutral`。 |

---

## 6. 资产校验与扩展建议

1. **挂载真实权重与轨迹**：
   - 默认从 `assets/motion/` 加载 `codes.bin` / `idle.bin` / `trajectories/*.bin`。`TrajectoryStore.loadFromDirectorySync()` 会核对 `sampleRateHz === 20`、`boneCount === 53` 与 `skeletonHash`。复现资产生成：`node src/build_motion_assets.mjs`。
   - 资产或权重缺失时输出告警，并分别标记 `assetMode: "fallback"` / `weightsMode: "fallback"`。
   - 决策权重默认从 `models/decision/*.json` 加载；`createAvatarEngine()` 会核对 `modelType`、维度、`paramCount` 与 `skeletonHash`。复现训练：`node src/train_phase2.mjs`。
2. **扩展新动作**：
   - 在 `src/assets/trajectory_store.mjs` 注册新的 `.bin` 轨道与骨骼掩码；
   - 在 `src/semantic/action_registry.mjs` 增加别名与白名单标准动作键；
   - 在 `src/semantic/prompts.mjs` 的 Slot 0 few-shot 中补充 1~2 组中文示例。
3. **验证方式**：
   - 运行 `npm test`，用 Node 内置测试覆盖四元数、Hermite/五次包络、平滑器、防火墙、资产哈希与双脚 FK。
   - 运行 `npm run test:smoke`，自动校验参数量规格（28,080 / 1,103 / 205 / 905）、53 骨 / 13 情绪枚举、Slot 0/1 分流逻辑（指令模式不调 Slot 1）、120 帧 20Hz 求解管线、`10Hz / 15s` 遥测滑窗、VRM 适配器写入，以及 `/api/health` 与 `/api/state` 中的 `assetMode` / `weightsMode`。
   - 运行 `node src/test_phase2.mjs`，校验序列划分、权重哈希与训练权重加载。
