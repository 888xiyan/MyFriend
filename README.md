# MyFriend

**一个大脑 + 一套协议 + 多种身体**

MyFriend 是一套面向本地低算力环境的解耦式交互角色与外设控制引擎。它把 **语义理解/对话（可插拔大脑）**、**协议仲裁与异步状态机（零 LLM 依赖边缘主控）** 以及 **轻量 MLP 决策 + 20Hz 约束求解（小脑与身体）** 彻底拆开，用统一的 JSON 信封驱动 3D VRM 虚拟人、模拟/真实智能灯及更多异构终端。

> 完整整体设计、协议契约与运行机制见主设计文档：**[docs/OVERALL_DESIGN.md](docs/OVERALL_DESIGN.md)**

---

## 核心特色

- **边缘主控与大模型彻底分离**：`src/edge/` 零 LLM 依赖，断网断云可独立运行“获取自身状态 → 等待输入 → 异步云端连接 → 结构化输入 → 优先级/状态仲裁 → 异步执行（`AbortSignal` + Watchdog）→ 完成/异常回写”闭环；大模型（本地 `0.8B` 或云端）只是通过异步信封通信的普通输入源之一。
- **不静默丢指令的神经中枢协议**：统一 `CommandEnvelope` 与 `ReceiptEnvelope`，支持层级资源锁（`contains` / `parallel_with`）、`epoch` 抢占、租约超时防死锁、CAS `state_version` 校验与 `cmd_id` 幂等去重；冲突时返回 `busy` / `preempted` / `already_on` / `stale_state` / `unsupported`（默认 `retry_allowed: false` 防循环）。
- **确定性意图编码器（方案一已落地）**：在零训练条件下将异构 JSON 稳定编码为 24 维定长向量（one-hot + 二维 **VA** 连续情绪坐标 + 归一化数值 + 存在标志位），并规划了 `texts.bin` 查表与轻量投影网络两条演进路线。
- **超轻量 MLP“小脑”控制**：所有决策模型均为百级~万级参数，**只挑离散片段 ID、状态、周期与目标朝向，不直接生成关节姿态**；真正的骨骼数据来自 `20Hz / 53 骨` `.bin` 轨迹库，经接缝 Hermite 衰减、五次包络 `slerp`、约束求解与临界阻尼平滑后写入 `@pixiv/three-vrm`。

---

## 整体架构

```mermaid
flowchart TB
    User["用户 (文字 / 语音 / 快捷按钮)"]

    subgraph Brain["Brain 大脑层 (可插拔，随时重启/换模型/断网)"]
        LLM["本地 Qwen 0.8B (llama-server --parallel 2) / 云端大模型"]
        Reflex["翻译层 / 反射弧 (Needle 3 快路径)"]
    end

    subgraph Edge["Edge 边缘设备主控 (零 LLM 依赖，单机自治)"]
        Hub["NeuralHub (结构化输入 → 优先级/锁/CAS 仲裁 → 异步回执)"]
        State["StateStore 低频语义快照 (state_version)"]
        Exec["异步执行器 (AbortSignal 抢占 + Watchdog 超时)"]
        VRM["身体 A: vrm_main (意图编码器 + 轻量 MLP + 20Hz 求解)"]
        Lamp["身体 B: lamp_living (幂等智能灯 / 外设)"]
    end

    User -->|对话 / 复杂指令| Brain
    User -->|本地按键 / 急停| Edge
    Brain -->|下行: CommandEnvelope| Hub
    Hub -.->|上行: ReceiptEnvelope / StateSnapshot| Brain
    Hub <--> State
    Hub -->|通过仲裁| Exec
    Exec --> VRM
    Exec --> Lamp
```

边缘设备主控内部遵循确定性闭环（详见 [docs/OVERALL_DESIGN.md](docs/OVERALL_DESIGN.md#21-边缘设备主控闭环)）：

```mermaid
flowchart TD
    A(获取自身状态) --> B(等待输入)
    B -->|异步| C((云端连接))
    D((本地输入)) --> F(结构化输入)
    B --> F
    E((云端输入)) --> F
    F --> G{判断<br/>输入优先级<br/>与自身状态}
    G -->|no| H(返回回执)
    G -->|yes| I(状态更新与加锁)
    I -->|异步执行| J(执行)
    J -->|异常/超时| K(异常状态更新与释放锁)
    J -->|执行完成| L(完成状态更新与释放锁)
```

---

## 意图编码器（Intent Encoder）

LLM（或反射弧）输出的 JSON 包含离散字符串、情绪枚举、连续数值与可能缺失的字段，无法直接喂给微型决策网络。[src/decision/intent_encoder.mjs](src/decision/intent_encoder.mjs) 负责在 **零训练** 前提下将其确定性编码为 `Float32Array(24)`：

| 下标 | 维度 | 字段 | 编码方式 | 设计目的 |
| :--- | :--- | :--- | :--- | :--- |
| `[0..3]` | 4 | `part` | one-hot | `[arm, head, torso, body]` |
| `[4..6]` | 3 | `side` | one-hot | `[left, right, center]` |
| `[7..10]` | 4 | `action` | one-hot | 标准动作键白名单前 4 槽 |
| `[11..13]` | 3 | `height` | one-hot | `[low, mid, high]` |
| `[14..15]` | 2 | `expression` | **Valence-Arousal 二维坐标** | `[-1, 1]`，保留“微微笑 → 超开心”的连续几何关系 |
| `[16..19]` | 4 | `amplitude / speed / hold / delay` | 线性归一化 `[0, 1]` | 缺失字段填默认值 |
| `[20..23]` | 4 | 存在标志位 `mask` | `0 / 1` | 严格区分“字段未传”与“显式传入零值” |

演进路线（见 [docs/plane.md](docs/plane.md)）：
1. **方案一（✅ 当前已落地）**：确定性拼装 24 维定长向量（零训练、可单测、可解释）。
2. **方案二（规划中）**：语义查表拼接（类似 `texts.bin`，离线 Embedding + 固定 PCA 基降维 + L2 归一化，新增动作名不改变输入维度）。
3. **方案三（规划中）**：轻量投影网络（积累成对“意图—动作”数据后，接一层极小 `Linear / MLP` 做跨模态对齐投影）。

---

## 轻量 MLP 控制与三层控身

身体控制严格分为 **“微型决策选招 → `.bin` 轨迹查表 → 20Hz 数学求解与平滑”** 三层，大模型全程不接触任何四元数或轨迹帧：

| 组件 | 对应源码 | 规模 / 结构 | 输入 | 输出 |
| :--- | :--- | :--- | :--- | :--- |
| **底座原型转移模型** | [body_transition.mjs](src/decision/body_transition.mjs) | 1 层 MLP，**28,080** 参数（`97 → 192 → 48`） | 过去 2 个原型 token one-hot | 48 个动作原型概率（叠加接缝角距惩罚与防重复） |
| **自发朝向模型** | [heading_model.mjs](src/decision/heading_model.mjs) | 岭回归，**205** 参数 | 前后 token、当前 yaw、历史角速度 | 每 `0.25s` 输出 `(sin, cos)` 与相对角速度，积分微转 `hips` |
| **底座行为策略** | [base_policy.mjs](src/decision/base_policy.mjs) | 1 层 MLP，**1,103** 参数（`18 → 32 → 15`） | 上次状态 + 休息/说话/活动强度（不含姿态） | 15 状态概率（`chat` / 13 段待机 / `activity`） |
| **局部技能与周期选择器** | [skill_selector.mjs](src/decision/skill_selector.mjs) | 小型 MLP，**3.9k – 15k** 参数 | **24 维意图向量** + 21 主干骨 126 维姿态/角速度 | 同类动作内 `argmax` 选出片段 ID 与重复周期 `[1..4]` |
| **角速度自回归先验** | [ar4_prior.mjs](src/decision/ar4_prior.mjs) | AR(4)，**905** 参数 | 最近 4 步角速度历史 | 低置信度时的平滑角速度先验 |

选出离散 ID 后，由以下两步生成最终写入 VRM 的 53 骨姿态：
1. **轨迹查表与混合**（[trajectory_store.mjs](src/assets/trajectory_store.mjs)、[blending.mjs](src/motion/blending.mjs)）：统一 `20Hz / 53 骨` 二进制轨迹库，接缝处用三次 Hermite 衰减残差，局部轨道按五次缓动包络做四元数 `slerp` 融合。
2. **20Hz 约束求解与滤波**（[controller.mjs](src/motion/controller.mjs)、[constraints.mjs](src/motion/constraints.mjs)、[smoother.mjs](src/motion/smoother.mjs)）：支撑脚接触检测 + 带约束非线性最小二乘求解（4 轮求解 / 8 轮恢复 / 失败回退上一帧可行姿态）+ 四元数局部切空间临界阻尼平滑（躯干 `0.85~1.6 Hz`、手臂 `0.9~4.5 Hz`）+ 骨长与关节限位硬验收。

---

## 桌面轮足狗（`src_dog`）

作为 MyFriend「多种身体」路线下的独立硬件仿真分支，[`src_dog/`](src_dog/) 存放**异构轮足桌面机器狗**（前轮随动 + 后腿驱动）的 MuJoCo 仿真与后续控制代码；真机硬件另议。完整说明见 [src_dog/README.md](src_dog/README.md)。

- **总体计划（5 阶段，按顺序推进，当前进度：阶段 1 进行中）**：
  1. **仿真（占位）**：在 MuJoCo 中用简化体与理想 PD 验证构型、重心、差速 + 姿态（`robot.xml`、`play.py`）。
  2. **建模**：与草图一致的 CAD / MJCF（肩高 ~20 cm、身长 ~25 cm，极限屈伸无干涉）。
  3. **测配件**：单买样机验证舵机 / 轮毂电机 / 电池 / BEC 的扭矩、电流、温升与延迟。
  4. **训练 MLP**：构建 Gym / mjlab 环境训练轻量策略（观测：陀螺、投影重力、关节角/速、上一拍动作、速度/姿态 command；动作：腿目标角 + 后轮目标速），导出 ONNX 或权重与 manifest。
  5. **仿真（对齐）**：用实测参数升级高保真仿真（力矩曲线、摩擦、延迟、电流限），对齐并微调 MLP，通过回归测试后再上真机。
- **阶段 1 v0 约定**：身长约 25 cm、机身高约 12 cm、腿长约 8 cm、质心略后移；前侧 1 俯仰 + 脚端球（代万向轮），后侧髋俯仰 + 膝 + 轮毂速度驱动；支持键盘遥控（`W/S` 前进/后退、`A/D` 差速转向、`Space` 停轮、`1/2/3` 站立/趴下/抬头、`Q` 退出）。

```bash
PY=/home/yhy/Projects/MyFriend/test/duck_test/microduck_rl/.venv/bin/python

cd /home/yhy/Projects/MyFriend/src_dog
MUJOCO_GL=egl $PY play.py    # 无显示器时用 egl；有桌面可省略
```

---

## 目录结构

```text
MyFriend/
├── README.md                  # 项目概览（本文件）
├── docs/
│   ├── OVERALL_DESIGN.md      # ★ 主设计文档：整体架构、边缘闭环、信封/回执/锁/Manifest 契约
│   ├── ARCHITECTURE.md        # v0.1 模块细节、双槽位提示词与 20Hz 数学管线
│   └── plane.md               # 开发与演进计划（LLM 联调、决策模型训练、意图编码器方案二/三、资产与 FK）
├── src_dog/                   # 桌面轮足狗（前轮随动 + 后腿驱动）MuJoCo 仿真与控制分支
│   ├── README.md              # 5 阶段计划与运行说明
│   ├── robot.xml              # MuJoCo 模型 v0（占位）
│   └── play.py                # 键盘遥控（无 MLP）
└── src/
    ├── index.mjs              # 统一装配入口
    ├── test_smoke.mjs         # 全链路与协议仲裁冒烟测试
    ├── test_edge_separation.mjs # 边缘/大模型分离、异步执行、AbortSignal 与看门狗测试
    ├── edge/                  # 边缘设备主控（零 LLM 依赖，断网可自治，默认端口 8770）
    │   ├── runtime.mjs
    │   └── server.mjs
    ├── brain/                 # 可插拔大脑服务（仅通过信封与边缘端通信）
    │   └── service.mjs
    ├── protocol/              # 神经中枢协议：信封、层级资源锁、状态快照与多身体适配器
    │   ├── envelopes.mjs
    │   ├── lock_manager.mjs
    │   ├── state_store.mjs
    │   ├── body_adapter.mjs
    │   └── hub.mjs
    ├── semantic/              # 双槽位 0.8B LLM 客户端、严格 JSON Schema 与动作注册表
    │   ├── prompts.mjs
    │   ├── schemas.mjs
    │   ├── action_registry.mjs
    │   └── llm_client.mjs
    ├── decision/              # 意图编码器与轻量 MLP / 岭回归 / AR(4) 决策模型
    │   ├── intent_encoder.mjs
    │   ├── math_net.mjs
    │   ├── body_transition.mjs
    │   ├── heading_model.mjs
    │   ├── base_policy.mjs
    │   ├── skill_selector.mjs
    │   ├── ar4_prior.mjs
    │   └── weight_io.mjs
    ├── assets/                # 20Hz / 53 骨协议常量、骨架哈希与 .bin 轨迹库
    │   ├── schema.mjs
    │   └── trajectory_store.mjs
    ├── motion/                # 四元数代数、混合、FK/约束求解、临界阻尼平滑与 20Hz 主控
    │   ├── quat.mjs
    │   ├── blending.mjs
    │   ├── constraints.mjs
    │   ├── smoother.mjs
    │   └── controller.mjs
    ├── gateway/               # 兼容网关（127.0.0.1:8769/api/message）、防火墙与生命周期
    │   ├── firewall.mjs
    │   ├── lifecycle.mjs
    │   ├── queue.mjs
    │   └── server.mjs
    └── presentation/          # @pixiv/three-vrm 写入适配器与 10Hz/15s 滑窗遥测看板
        ├── vrm_adapter.mjs
        └── telemetry.mjs
```

---

## 快速开始

环境要求：**Node.js >= 18**（核心模块零第三方依赖）。

```bash
# 运行六层管线与神经中枢协议仲裁冒烟测试
node src/test_smoke.mjs

# 运行边缘设备/大模型彻底分离、异步执行与看门狗测试
node src/test_edge_separation.mjs
```

启动兼容演示页的网关（默认加载 Needle R6 20 层权重 `/var/tmp/needle-runs/r6/myfriend_20l.cact`，监听 `127.0.0.1:8769`）：

```bash
node src/start_gateway.mjs
```

本地 `Qwen3.5-0.8B` 仍可选。启动后，演示页可切到「Needle + 本地模型」或「仅本地 LLM」：

```bash
llama-server -m ./models/llm/Qwen3.5-0.8B-Q8_0.gguf --parallel 2 --host 127.0.0.1 --port 8081
```

代码中使用解耦双端（或兼容网关）：

```js
import { createAvatarEngine, FRAME_DT } from './src/index.mjs';

const engine = createAvatarEngine({
  llamaServerUrl: 'http://127.0.0.1:8080',
  enableRuleFallback: true,
});

// 独立启动零 LLM 依赖的边缘主控服务（默认 127.0.0.1:8770）
await engine.edgeServer.start({ host: '127.0.0.1', port: 8770 });

// 或启动兼容演示页的统一网关（默认 127.0.0.1:8769/api/message）
// await engine.gateway.startServer({ host: '127.0.0.1', port: 8769 });

// 20Hz 控制循环
const frame = engine.motionController.step(FRAME_DT);
engine.telemetry.record(frame.telemetry);
```

---

## 文档导航

- **★ 整体架构与协议设计（推荐先读）**：[docs/OVERALL_DESIGN.md](docs/OVERALL_DESIGN.md)
- **v0.1 实现细节、双槽位提示词与数学管线**：[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- **桌面轮足狗（`src_dog`）计划与运行说明**：[src_dog/README.md](src_dog/README.md)
- **开发与演进计划**：[docs/plane.md](docs/plane.md)
