# MyFriend

**本地 0.8B 语言模型 × 微型决策网络 × 20Hz 约束求解的解耦式 VRM 虚拟伙伴动作引擎**

MyFriend 将“听懂话与说话”和“身体怎么动”彻底解耦：本地运行的 `Qwen3.5-0.8B` 绝不接触任何四元数、关节角度或轨迹帧，只输出受严格 JSON Schema 约束的语义意图或对话表情；真正的肢体控制交由一组千级~万级参数的微型决策模型、二进制轨迹查表库与纯数学 20Hz 约束求解管线完成，从而在低算力本地设备上实现稳定、丝滑、不抖动、不穿帮的实时 3D 角色交互。

---

## 核心亮点

- **零幻觉的语义-动作隔离**：0.8B LLM 跑在本地 `llama-server --parallel 2` 上，通过 **Slot 0 / Slot 1 双 KV Cache 槽位物理隔离**，指令模式下根本不调用对话槽位，响应快且确定性强。
- **超轻量“小脑”决策层**：底座转移（28,080 参数 MLP）、自发朝向（205 参数岭回归）、行为策略（1,103 参数 MLP）、局部技能/周期选择器（3.9k–15k 参数）与 AR(4) 角速度先验（905 参数）只挑离散片段 ID、状态与朝向，不生成关节姿态。
- **确定性轨迹查表与平滑融合**：统一 `20Hz / 53 骨` 二进制轨迹库（`.bin`），接缝处用三次 Hermite 衰减残差，局部轨道按五次缓动包络做四元数 `slerp` 融合。
- **可验收的 20Hz 约束求解管线**：每帧执行支撑脚接触检测、带约束非线性最小二乘求解（最多 4 轮求解 / 8 轮恢复，失败自动回退上一帧可行姿态）、四元数切空间临界阻尼平滑（区分躯干与手臂频率）以及骨长/限位硬验收。
- **清晰的六层工程架构**：每一层职责单一、接口可测，可独立替换模型权重、轨迹资产或前端渲染端。

---

## 六层架构一览

```mermaid
flowchart TD
    L1["1. 交互与呈现层 (UI / Three.js + @pixiv/three-vrm / 10Hz 遥测)"]
    L2["2. 网关与编排层 (HTTP 接口 / 生命周期 / 队列抢占 / 白名单防火墙)"]
    L3["3. 语义与对话层 (Qwen3.5-0.8B 双 KV Cache: Slot 0 意图 / Slot 1 对话)"]
    L4["4. 动作决策层 (微型 MLP / 岭回归 / AR(4) / 状态机)"]
    L5["5. 资产与协议层 (.bin 轨迹库 / 元数据 / 骨架哈希校验)"]
    L6["6. 姿态混合与求解层 (Hermite 残差 / 五次包络 slerp / 约束 IK / 临界阻尼)"]

    L1 -->|文本 / 按钮| L2
    L2 -->|每条必经| L3
    L3 -->|JSON 意图 / 情绪| L2
    L2 -->|通过防火墙的指令| L4
    L4 -->|离散 ID / 朝向 / 周期| L6
    L5 -->|20Hz 53 骨轨迹| L6
    L6 -->|53 骨四元数 + 根位移 + 表情| L1
```

---

## 目录结构

```text
MyFriend/
├── README.md                  # 项目简介（本文件）
├── LICENSE                    # MIT；第三方模型/运行时/参考库协议见文内说明
├── package.json               # ESM 工程入口：start / test / test:smoke / lint
├── docs/
│   ├── ARCHITECTURE.md        # 详细设计与协议文档（双槽位、三层控身、六层架构、数学管线）
│   ├── OVERALL_DESIGN.md      # 整体演进设计（大脑 / 协议 / 多种身体）
│   ├── NEEDLE_TRAINING.md     # Needle 3 中文反射弧多轮训练方案
│   └── plane.md               # 四阶段落地计划
├── assets/motion/             # 自有 20Hz / 53 骨 codes.bin、idle.bin 与局部动作轨迹
├── models/llm/                # 本地 GGUF 权重（gitignore，不入库）
├── models/decision/           # 训练导出的决策模型权重 JSON
├── models/needle/             # Needle 工具契约、数据集与评测脚本；权重文件不入库
├── runtime/                   # 本地 llama-server 二进制（gitignore，不入库）
├── test/                      # node:test 单元测试（四元数、包络、防火墙、资产哈希、FK）
└── src/
    ├── index.mjs              # 统一装配入口
    ├── start_llama.mjs        # 启动 llama-server --parallel 2
    ├── start_gateway.mjs      # 启动本地网关 127.0.0.1:8769
    ├── train_phase2.mjs       # 训练 5 个决策模型并导出权重
    ├── build_motion_assets.mjs # 生成 assets/motion 自有轨迹库
    ├── convert_assets.mjs     # 可选：本地转换外部 20Hz 轨迹
    ├── lint.mjs               # 零依赖语法检查
    ├── test_smoke.mjs         # 零依赖端到端冒烟测试
    ├── test_phase1_e2e.mjs    # 阶段一真模型联调（关闭规则兜底）
    ├── test_phase2.mjs        # 阶段二权重规格、哈希校验与加载验收
    ├── training/              # 训练数据集生成（20Hz / 53 骨，按序列划分）
    │   └── dataset.mjs
    ├── assets/                # 第 5 层：协议常量、53 骨定义、.bin 轨迹库加载与采样
    │   ├── schema.mjs
    │   └── trajectory_store.mjs
    ├── semantic/              # 第 3 层：双槽位提示词、JSON Schema、动作键注册表与客户端
    │   ├── prompts.mjs
    │   ├── schemas.mjs
    │   ├── action_registry.mjs
    │   └── llm_client.mjs
    ├── decision/              # 第 4 层：意图编码器、微型 MLP、岭回归、技能选择器与 AR(4) 先验
    │   ├── math_net.mjs
    │   ├── intent_encoder.mjs
    │   ├── body_transition.mjs
    │   ├── heading_model.mjs
    │   ├── base_policy.mjs
    │   ├── skill_selector.mjs
    │   ├── ar4_prior.mjs
    │   └── weight_io.mjs
    ├── motion/                # 第 6 层：四元数代数、混合、约束求解、临界阻尼与 20Hz 主控
    │   ├── quat.mjs
    │   ├── fk.mjs
    │   ├── blending.mjs
    │   ├── constraints.mjs
    │   ├── smoother.mjs
    │   └── controller.mjs
    ├── gateway/               # 第 2 层：白名单防火墙、生命周期管理、指令队列与 HTTP 网关
    │   ├── firewall.mjs
    │   ├── lifecycle.mjs
    │   ├── queue.mjs
    │   └── server.mjs
    ├── protocol/              # 神经中枢：统一信封、层级资源锁、状态快照与多身体适配
    │   ├── envelopes.mjs
    │   ├── lock_manager.mjs
    │   ├── state_store.mjs
    │   ├── body_adapter.mjs
    │   └── hub.mjs
    └── presentation/          # 第 1 层：VRM 渲染写入适配器与 10Hz/15s 滑窗遥测缓冲
        ├── vrm_adapter.mjs
        └── telemetry.mjs
```

---

## 快速开始

环境要求：**Node.js >= 18**（核心代码零第三方依赖，可直接使用 Node.js v22 运行）。

```bash
# 生成/校验自有动作资产，并运行单元测试与冒烟测试（无需 GPU 或本地模型）
npm run build:assets
npm test
npm run test:smoke
npm run lint

# 在真实 assets/motion 轨迹上复现决策模型训练，并验收权重加载
npm run train
node src/test_phase2.mjs
```

接入本地 `Qwen3.5-0.8B` 推理服务：

```bash
# 终端 1：以双并行槽位启动 llama-server，隔离 Slot 0 与 Slot 1 的 KV Cache
# 默认监听 127.0.0.1:8081（若本机 8080 已被其他服务占用）
node src/start_llama.mjs

# 终端 2：启动网关。阶段一验收默认关闭规则兜底，走真模型
ENABLE_RULE_FALLBACK=false node src/start_gateway.mjs

# 终端 3：4 类指令端到端验收
node src/test_phase1_e2e.mjs
```

`start_llama.mjs` 默认加载 `models/llm/Qwen3.5-0.8B-Q8_0.gguf`（若不存在则回退 `Q4_K_M`），并启用 `--parallel 2 --jinja --reasoning off --cache-prompt -c 16384 -ngl 99`。可用环境变量 `MODEL_PATH`、`LLAMA_PORT`、`LLAMA_SERVER_URL` 覆盖。

在代码中使用引擎：

```js
import { createAvatarEngine, FRAME_DT, applyFrameToVRM } from './src/index.mjs';

const engine = createAvatarEngine({
  llamaServerUrl: 'http://127.0.0.1:8081',
  enableRuleFallback: false,
});

// 启动本地 HTTP 网关（默认 127.0.0.1:8769，暴露 /api/health, /api/state, /api/message, /api/release）
await engine.gateway.startServer({ host: '127.0.0.1', port: 8769 });

// 20Hz 控制循环（每 50ms 推进一帧）
const frame = engine.motionController.step(FRAME_DT);
engine.telemetry.record(frame.telemetry);
// applyFrameToVRM(vrm, frame);
```

---

## 深入阅读

- **整体演进设计（一个大脑 + 一套协议 + 多种身体）**：[docs/OVERALL_DESIGN.md](docs/OVERALL_DESIGN.md)
- **现行 v0.1 架构与数学管线**：[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- **开发与落地计划**：[docs/plane.md](docs/plane.md)
- **Needle 3 中文反射弧多轮训练方案**：[docs/NEEDLE_TRAINING.md](docs/NEEDLE_TRAINING.md)
