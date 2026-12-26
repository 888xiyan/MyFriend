# MyFriend

**一个大脑 + 一套协议 + 多种身体 + 演员外包公司（Agency）**

MyFriend 是一套面向本地低算力环境的解耦式交互角色与多形态身体控制项目。当前已从单角色演示升级为 **“演员外包公司”调度平台**：任何角色只需按标准合同（`actors/<actor_id>/<version>/`）打包自包含资产（身份、头像、灵魂、记忆、VRM、`.bin`、MLP、IK），即可接入多资源池与轻量剧场工作。

> 全局整体设计见 **[docs/OVERALL_DESIGN.md](docs/OVERALL_DESIGN.md)**，演员公司演进计划见 **[docs/AGENCY_PLAN.md](docs/AGENCY_PLAN.md)**。

---

## 核心特色

- **自包含演员包与多版本管理**：按 `actors/<actor_id>/<version>/` 管理演员的身份、头像、灵魂（`soul.md`）、记忆（`memory.md`）、聊天记录（`chat_history.json`，默认不导出）、`VRM`、`.bin`、`MLP` 与 `ik/profile.json`；支持 Preflight 校验、一键复制递增版本、自由勾选导出 `.zip`。
- **多资源池与双通道调度（Agency）**：支持 `fast / slow / tts / encoder` 多实例并发控制、有序路由与 `explain` 诊断；内部详情预览占 1 名额（主进程托管），外部调用拉起独立 `worker_host` 子进程并移交句柄（严禁注入内部提示词，自带超时自毁）。
- **本地 `Qwen3.5-2B-FP8`（SGLang）+ Edge TTS 闭环**：零显存 Edge TTS 词级边界字幕 + `AnalyserNode` 实时口型 + VA 表情混合器 + 表情/标签 TTS 清洗 + `allow_control` 动作权限开关与 `20Hz sparse_frames` 播放。
- **边缘主控与神经中枢协议**：`src_vrm/edge/` 零 LLM 依赖自治运行；统一 `CommandEnvelope` / `ReceiptEnvelope`、层级资源锁、`epoch` 抢占与 CAS 校验。

---

## 仓库总览

```text
MyFriend/
├── README.md                    # 项目总导航（本文件）
├── package.json                 # Node 脚本入口（lint / test / start / train）
├── myfriend.config.json         # 本地资源池配置（示例见 myfriend.config.example.json）
├── routes.json                  # 本地有序路由配置（示例见 routes.example.json）
├── web/                         # ★ 正式版 Web 控制台（演员大厅 / 公共资源 / 上传 / 手办台轻量剧场）
├── actors/                      # ★ 自包含演员包目录（actors/<actor_id>/<version>/）
│   └── default/1.0.0/           # 默认演员（actor.json, soul.md, memory.md, motion/, decision/, ik/, parser/）
├── docs/                        # ★ 全局级文档
│   ├── OVERALL_DESIGN.md        # 整体架构、边缘闭环与协议契约
│   ├── AGENCY_PLAN.md           # “演员外包公司”整体演进计划
│   ├── ACTORS_GUIDE.md          # 演员包编写、校验、上传与导出说明
│   └── EXTERNAL_CALLING_GUIDE.md # 外部程序调用、Worker 移交与剧场协议说明
├── src_vrm/                     # ★ VRM 演员引擎与 Agency 调度宿主
│   ├── README.md                # 演员与公司职能说明及常用命令
│   └── docs/                    # ARCHITECTURE.md、plane.md、eval-motion-report.json
├── models/                      # ★ 全部模型权重、服务与评测文档
│   ├── README.md                # llm / needle / decision 总览
│   ├── docs/                    # EVAL_PLAN.md、EVAL_REPORT.md
│   ├── llm/                     # 本地 Qwen3.5-0.8B GGUF（ignored）
│   ├── needle/                  # Needle 3 反射弧工具定义与本地服务
│   └── decision/                # 5 个决策层 MLP/岭回归/AR(4) 导出权重
├── src_dog/                     # 桌面轮足狗 MuJoCo 分支（ignored）
├── assets/motion/               # 默认 20Hz / 53 骨 .bin 轨迹库与 manifest
├── eval/                        # Needle 3 与决策 MLP 评测脚本及测试集
└── test/                        # 单元测试（node:test）
```

---

## 快速开始

环境要求：**Node.js >= 18**（核心模块零第三方依赖）；Edge TTS 需安装 `.venv` 中的 `edge-tts`（`src_vrm/tts/requirements.txt`）。

```bash
# 语法检查、单元测试、冒烟测试、边缘分离测试
npm run lint
npm test
npm run test:smoke
npm run test:edge

# 启动网关与正式 Web 控制台（默认 http://127.0.0.1:8769/）
npm run start
# 若未准备 Needle 权重，可用：ENABLE_NEEDLE=false npm run start
```

---

## 文档导航

- **全局架构与协议设计**：[docs/OVERALL_DESIGN.md](docs/OVERALL_DESIGN.md)
- **演员外包公司演进计划**：[docs/AGENCY_PLAN.md](docs/AGENCY_PLAN.md)
- **演员包编写说明**：[docs/ACTORS_GUIDE.md](docs/ACTORS_GUIDE.md)
- **外部程序调用说明**：[docs/EXTERNAL_CALLING_GUIDE.md](docs/EXTERNAL_CALLING_GUIDE.md)
- **VRM 引擎与 Agency 职能**：[src_vrm/README.md](src_vrm/README.md) · [src_vrm/docs/ARCHITECTURE.md](src_vrm/docs/ARCHITECTURE.md) · [src_vrm/docs/plane.md](src_vrm/docs/plane.md)
- **模型与评测文档**：[models/README.md](models/README.md) · [models/docs/EVAL_PLAN.md](models/docs/EVAL_PLAN.md) · [models/docs/EVAL_REPORT.md](models/docs/EVAL_REPORT.md)
- **桌面轮足狗文档**：[src_dog/README.md](src_dog/README.md) · [src_dog/docs/NOTES.md](src_dog/docs/NOTES.md)
