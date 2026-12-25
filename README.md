# MyFriend

**一个大脑 + 一套协议 + 多种身体**

MyFriend 是一套面向本地低算力环境的解耦式交互角色与多形态身体控制项目。项目按模块聚拢为清晰的顶层目录：**`src_vrm/`（VRM 虚拟伙伴引擎）**、**`src_dog/`（桌面轮足狗仿真分支）**、**`src_duck/`（参考/双足分支，ignored）** 与 **`models/`（LLM / Needle / 决策 MLP 权重与评测文档）**，每个目录各自维护独立的 `README.md` 与 `docs/`。

> 全局整体设计、协议契约与运行机制见主设计文档：**[docs/OVERALL_DESIGN.md](docs/OVERALL_DESIGN.md)**

---

## 核心特色

- **边缘主控与大模型彻底分离**：`src_vrm/edge/` 零 LLM 依赖，断网断云可独立运行“获取自身状态 → 等待输入 → 异步云端连接 → 结构化输入 → 优先级/状态仲裁 → 异步执行（`AbortSignal` + Watchdog）→ 完成/异常回写”闭环。
- **不静默丢指令的神经中枢协议**：统一 `CommandEnvelope` 与 `ReceiptEnvelope`，支持层级资源锁（`contains` / `parallel_with`）、`epoch` 抢占、租约超时防死锁、CAS `state_version` 校验与 `cmd_id` 幂等去重（默认 `retry_allowed: false` 防循环）。
- **确定性意图编码器**：在零训练条件下将异构 JSON 稳定编码为 24 维定长向量（one-hot + 二维 **VA** 连续情绪坐标 + 归一化数值 + 存在标志位），详见 [src_vrm/docs/ARCHITECTURE.md](src_vrm/docs/ARCHITECTURE.md)。
- **超轻量 MLP“小脑”控制**：所有决策模型均为百级~万级参数，**只挑离散片段 ID、状态、周期与目标朝向，不直接生成关节姿态**；配合 `20Hz / 53 骨` `.bin` 轨迹库、约束求解与临界阻尼平滑驱动 VRM 渲染。

---

## 仓库总览

```text
MyFriend/
├── README.md                  # 项目总导航（本文件）
├── package.json               # Node 脚本入口（lint / test / start / train）
├── docs/                      # ★ 全局级文档
│   ├── OVERALL_DESIGN.md      # 整体架构、边缘闭环、信封/回执/锁/Manifest 契约
│   └── plane.md               # 全局开发与演进计划
├── src_vrm/                   # ★ VRM 虚拟伙伴动作与对话引擎（原 ./src）
│   ├── README.md              # 模块说明与常用命令
│   └── docs/                  # ARCHITECTURE.md、eval-motion-report.json
├── models/                    # ★ 全部模型权重、服务与评测文档
│   ├── README.md              # llm / needle / decision 总览
│   ├── docs/                  # EVAL_PLAN.md、EVAL_REPORT.md、phase/eval 指标 JSON
│   ├── llm/                   # 本地 Qwen3.5-0.8B GGUF（ignored）
│   ├── needle/                # Needle 3 反射弧工具定义与本地服务
│   └── decision/              # 5 个决策层 MLP/岭回归/AR(4) 导出权重
├── src_dog/                   # 桌面轮足狗（前轮随动 + 后腿驱动）MuJoCo 分支（ignored）
│   ├── README.md              # 5 阶段计划与运行说明
│   └── docs/                  # NOTES.md
├── src_duck/                  # 参考双足机器人项目（microduck，ignored）
├── assets/motion/             # VRM 20Hz / 53 骨 .bin 轨迹库与 manifest
├── eval/                      # Needle 3 与决策 MLP 评测脚本及测试集
└── test/                      # 单元测试（node:test）
```

---

## 模块入口

| 模块 | 目录 | 独立文档 | 当前状态 |
| :--- | :--- | :--- | :--- |
| **VRM 引擎与神经中枢** | [`src_vrm/`](src_vrm/) | [README](src_vrm/README.md) · [docs/ARCHITECTURE.md](src_vrm/docs/ARCHITECTURE.md) | 六层管线、Edge/Brain 分离与协议仲裁已跑通 |
| **模型与评测** | [`models/`](models/) | [README](models/README.md) · [docs/EVAL_PLAN.md](models/docs/EVAL_PLAN.md) · [docs/EVAL_REPORT.md](models/docs/EVAL_REPORT.md) | 5 个决策模型已训练；Needle 3 与 MLP 已建立评测套件 |
| **桌面轮足狗** | [`src_dog/`](src_dog/) | [README](src_dog/README.md) · [docs/NOTES.md](src_dog/docs/NOTES.md) | 阶段 1 进行中（MuJoCo 占位体 + 键盘遥控，无 MLP） |

---

## 快速开始

环境要求：**Node.js >= 18**（核心模块零第三方依赖）。

```bash
# 语法检查与单元测试
npm run lint
npm test

# 全链路冒烟 + 协议仲裁校验
npm run test:smoke

# 边缘设备/大模型彻底分离、异步执行与看门狗测试
npm run test:edge

# 启动兼容演示页的网关（默认 127.0.0.1:8769）
npm run start
```

桌面轮足狗阶段 1 快速运行（详见 [src_dog/README.md](src_dog/README.md)）：

```bash
PY=/home/yhy/Projects/MyFriend/test/duck_test/microduck_rl/.venv/bin/python
cd /home/yhy/Projects/MyFriend/src_dog
MUJOCO_GL=egl $PY play.py
```

---

## 文档导航

- **★ 全局整体架构与协议设计**：[docs/OVERALL_DESIGN.md](docs/OVERALL_DESIGN.md)
- **开发与演进计划**：[docs/plane.md](docs/plane.md)
- **VRM 引擎文档**：[src_vrm/README.md](src_vrm/README.md) · [src_vrm/docs/ARCHITECTURE.md](src_vrm/docs/ARCHITECTURE.md)
- **模型与评测文档**：[models/README.md](models/README.md) · [models/docs/EVAL_PLAN.md](models/docs/EVAL_PLAN.md) · [models/docs/EVAL_REPORT.md](models/docs/EVAL_REPORT.md)
- **桌面轮足狗文档**：[src_dog/README.md](src_dog/README.md) · [src_dog/docs/NOTES.md](src_dog/docs/NOTES.md)
