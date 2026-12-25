# `models` — 模型权重、推理服务与评测文档

集中管理 MyFriend 的三类模型与全部模型侧评测/训练指标文档。大体积二进制权重（`.gguf`、`.cact`、`.safetensors`）已在根目录 `.gitignore` 中忽略。

## 目录结构

```text
models/
├── README.md                  # 模型目录总览（本文件）
├── docs/                      # 模型相关文档与指标报告
│   ├── EVAL_PLAN.md           # Needle 3 × 决策层 MLP 评估计划
│   ├── EVAL_REPORT.md         # Needle 3 × 决策层 MLP 评估报告
│   ├── eval-mlp-report.json   # MLP 数据规模扩展（Scaling）与消融指标
│   ├── eval-needle-report.json # Needle 3 多工具档位与复杂口语评测结果
│   ├── phase1-metrics.json    # Qwen3.5-0.8B 双槽 llama-server 延迟与指标（本地生成，ignored）
│   └── phase2-metrics.json    # 决策层 5 个模型训练/验证集指标（本地生成，ignored）
├── llm/                       # 本地语言模型 GGUF 权重（ignored）
│   ├── Qwen3.5-0.8B-Q4_K_M.gguf
│   └── Qwen3.5-0.8B-Q8_0.gguf
├── needle/                    # 超轻量反射弧（Needle 3）工具定义与本地服务
│   ├── tools.json             # 4 个基础工具与保守 triggers 规则
│   ├── schema.py              # 输出 schema 定义
│   └── serve.py               # 本地 Needle 推理服务
└── decision/                  # VRM 决策层 5 个轻量模型导出权重 JSON
    ├── body_transition.json   # 底座原型转移 MLP（28,080 参数）
    ├── base_policy.json       # 底座行为策略 MLP（1,103 参数）
    ├── heading.json           # 自发朝向岭回归（205 参数）
    ├── skill_selector.json    # 局部技能与周期选择器 MLP（12,066 参数）
    └── ar4_prior.json         # AR(4) 角速度自回归先验（905 参数）
```

## 训练与评测入口（在仓库根目录执行）

```bash
# 重新训练阶段 2 决策层模型并输出 models/docs/phase2-metrics.json
npm run train

# 评测决策层 MLP 规模扩展（输出 models/docs/eval-mlp-report.json）
node eval/eval_mlp_scaling.mjs

# 评测 Needle 3
node eval/eval_needle.mjs
```

## 文档导航

- **评估计划**：[docs/EVAL_PLAN.md](docs/EVAL_PLAN.md)
- **评估报告**：[docs/EVAL_REPORT.md](docs/EVAL_REPORT.md)
- **项目全局设计**：[../docs/OVERALL_DESIGN.md](../docs/OVERALL_DESIGN.md)
- **VRM 引擎源码**：[../src_vrm/README.md](../src_vrm/README.md)
