# `src_vrm` — 演员引擎与 Agency 调度宿主

`src_vrm/` 同时承担 **“演员（Actors）执行引擎”** 与 **“外包公司（Agency）调度宿主”** 两大职能：

- **公司职能（`agency/` + `gateway/` + `protocol/`）**：只负责 **接单、校验、资源池管理、路由分配、并发与生命周期托管**，不包办演员私有资产生产，也不向外部 Worker 注入项目内部提示词。
- **演员职能（`motion/` + `decision/` + `semantic/` + `presentation/` + `tts/`）**：负责每个演员自身的 `20Hz / 53 骨` 运动求解、IK/握持残差、VA 表情混合、Edge TTS 与实时口型、以及受权限控制的动作工具执行。

> 编写新演员包请看 **[docs/ACTORS_GUIDE.md](../docs/ACTORS_GUIDE.md)**；外部程序调用与 Worker 移交请看 **[docs/EXTERNAL_CALLING_GUIDE.md](../docs/EXTERNAL_CALLING_GUIDE.md)**。

---

## 职能划分

| 角色 | 职责边界 | 核心模块 |
| :--- | :--- | :--- |
| **公司（Agency）** | 扫描多版本演员花名册、Preflight 校验、管理 `fast/slow/tts/encoder` 资源池与并发水位、有序路由 `explain`、双通道派活（`internal_preview` / `external_worker`）、独立子进程存活探活与超时回收、演员 ZIP 导出 | `agency/`（`config` / `pools` / `preflight` / `actor_registry` / `router` / `dispatcher` / `worker_host` / `zip_export`）、`gateway/server.mjs` |
| **协议与自治底座** | 统一 `CommandEnvelope` / `ReceiptEnvelope`、层级资源锁、`epoch` 抢占、CAS 校验、零 LLM 依赖的边缘自治闭环 | `protocol/`、`edge/`、`brain/` |
| **演员（Actors）** | 身份/头像/灵魂/记忆/聊天记录独立存放在 `actors/<actor_id>/<version>/`；执行 `20Hz` 轨迹融合与约束求解、解析式 Two-Bone IK 与跳跃接球残差、VA 表情混合 + 眨眼/微动、实时音频口型、SGLang 对话与 `[act:xx]` 权限执行 | `motion/`（含 `arm_ik.mjs`）、`decision/`、`semantic/`（含 `sglang_client.mjs`、`segment_parser.mjs`）、`presentation/`（含 `expression_mixer.mjs`、`lip_sync.mjs`）、`tts/` |

---

## 目录结构

```text
src_vrm/
├── index.mjs                  # 统一装配入口（createAvatarEngine）
├── start_gateway.mjs          # 网关与正式 Web 控制台启动入口（默认 127.0.0.1:8769）
├── start_llama.mjs            # 本地 llama-server 启动脚本
├── build_motion_assets.mjs    # 生成 authored .bin 轨迹资产
├── convert_assets.mjs         # 资产格式转换 / 可选 HAST-SEC 重定向
├── train_phase2.mjs           # 阶段 2 决策层模型离线训练脚本
├── lint.mjs                   # 零依赖语法检查（覆盖 src_vrm/ 与 test/）
├── agency/                    # ★ 公司调度层（资源池、花名册、Preflight、路由、Worker 移交、ZIP 导出）
├── gateway/                   # HTTP/SSE 网关、静态托管 web/、防火墙、剧场多步闭环（stage_session.mjs）
├── protocol/                  # NeuralHub、统一信封、层级资源锁、StateStore 与 BodyAdapter
├── edge/                      # 边缘设备主控（零 LLM 依赖，默认 127.0.0.1:8770）
├── brain/                     # 可插拔大脑服务（仅通过信封与边缘端通信）
├── semantic/                  # Needle / llama / SGLang 客户端、流式标签切句、本体感觉格式化
├── decision/                  # 24 维意图编码器、轻量 MLP、岭回归、AR(4) 先验与权重 IO
├── assets/                    # 20Hz / 53 骨协议常量、骨架哈希与 .bin 轨迹库
├── motion/                    # 四元数、混合、双脚 FK、约束求解、平滑、Two-Bone IK 与 20Hz 主控
├── presentation/              # @pixiv/three-vrm 适配、VA 表情混合器、音频口型与遥测滑窗
├── tts/                       # Edge TTS 轻量子进程适配与文本清洗（忽略 Emoji/控制标签）
├── training/                  # 决策模型离线训练与数据集辅助模块
└── docs/
    ├── ARCHITECTURE.md        # 六层架构、双槽提示词与 20Hz 数学管线
    ├── plane.md               # VRM 表现力与动作演进计划（嘴型 → 表情 → 复杂动作）
    └── eval-motion-report.json # 复杂运动回放与物理指标评测报告
```

---

## 常用命令（在仓库根目录执行）

```bash
npm run lint         # 语法检查
npm test             # 运行 test/*.mjs 单元测试
npm run test:smoke   # 全链路冒烟 + 协议仲裁校验
npm run test:edge    # 边缘/大脑分离与异步看门狗校验
npm run test:phase2  # 决策模型权重校验
npm run start        # 启动网关与正式 Web 控制台（http://127.0.0.1:8769/）
```

---

## 文档导航

- **演员包编写说明**：[../docs/ACTORS_GUIDE.md](../docs/ACTORS_GUIDE.md)
- **外部程序调用说明**：[../docs/EXTERNAL_CALLING_GUIDE.md](../docs/EXTERNAL_CALLING_GUIDE.md)
- **演员公司演进计划**：[../docs/AGENCY_PLAN.md](../docs/AGENCY_PLAN.md)
- **VRM 引擎架构与数学管线**：[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- **表现力与动作演进计划**：[docs/plane.md](docs/plane.md)
- **全局整体设计**：[../docs/OVERALL_DESIGN.md](../docs/OVERALL_DESIGN.md)
- **模型权重与评测**：[../models/README.md](../models/README.md)
