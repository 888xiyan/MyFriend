# `src_vrm` — VRM 虚拟伙伴动作与对话引擎

MyFriend 的 VRM 身体与神经中枢实现目录，负责“边缘主控（零 LLM 依赖）+ 可插拔大脑服务 + 轻量决策 MLP + 20Hz 约束求解管线 + 兼容网关”。

## 目录结构

```text
src_vrm/
├── index.mjs                  # 统一装配入口（createAvatarEngine）
├── start_gateway.mjs          # 兼容演示页网关入口（默认 127.0.0.1:8769）
├── start_llama.mjs            # 本地 llama-server 启动脚本
├── build_motion_assets.mjs    # 生成 authored .bin 轨迹资产
├── convert_assets.mjs         # 资产格式转换 / 可选 HAST-SEC 重定向
├── train_phase2.mjs           # 阶段 2 决策层模型离线训练脚本
├── lint.mjs                   # 零依赖语法检查（覆盖 src_vrm/ 与 test/）
├── test_smoke.mjs             # 全链路与协议仲裁冒烟测试
├── test_edge_separation.mjs   # 边缘主控/大脑分离、异步执行、AbortSignal 与看门狗测试
├── test_phase1_e2e.mjs        # 本地 Qwen 0.8B 双槽端到端测试
├── test_phase2.mjs            # 阶段 2 权重加载与推理校验
├── docs/
│   ├── ARCHITECTURE.md        # ★ v0.1 六层架构、双槽提示词与 20Hz 数学管线
│   └── eval-motion-report.json # 复杂运动回放与物理指标评测报告
├── edge/                      # 边缘设备主控（零 LLM 依赖，默认 127.0.0.1:8770）
├── brain/                     # 可插拔大脑服务（仅通过信封与边缘端通信）
├── protocol/                  # NeuralHub、统一信封、层级资源锁、StateStore 与 BodyAdapter
├── semantic/                  # 双槽 LLM / Needle 客户端、JSON Schema、动作注册表与本体感觉格式化
├── decision/                  # 24 维意图编码器、轻量 MLP、岭回归、AR(4) 先验与权重 IO
├── assets/                    # 20Hz / 53 骨协议常量、骨架哈希与 .bin 轨迹库
├── motion/                    # 四元数代数、混合、双脚 FK、约束求解、临界阻尼平滑与 20Hz 主控
├── gateway/                   # 兼容网关（/api/message）、防火墙与生命周期管理
├── presentation/              # @pixiv/three-vrm 写入适配器与 10Hz/15s 滑窗遥测看板
└── training/                  # 决策模型离线训练与数据集辅助模块
```

## 常用命令（在仓库根目录执行）

```bash
npm run lint                       # 语法检查
npm test                           # 运行 test/*.mjs 单元测试
npm run test:smoke                 # 全链路冒烟 + 协议仲裁校验
npm run test:edge                  # 边缘/大脑彻底分离与异步看门狗校验
npm run test:phase2                # 决策模型权重校验
npm run start                      # 启动网关（127.0.0.1:8769）
```

## 文档导航

- **VRM 引擎架构与数学管线**：[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- **复杂运动物理指标报告**：[docs/eval-motion-report.json](docs/eval-motion-report.json)
- **项目全局设计**：[../docs/OVERALL_DESIGN.md](../docs/OVERALL_DESIGN.md)
- **模型权重与评测**：[../models/README.md](../models/README.md)
