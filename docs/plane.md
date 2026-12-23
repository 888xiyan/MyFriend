# MyFriend 开发与落地计划（plane.md）

本文档规划 MyFriend 从“可运行的六层架构原型”推进到“真本地 Qwen 0.8B + 真动作资产/权重 + 双脚 FK 约束 + 实机演示”的四个阶段。

> 当前进度基线：阶段 1、阶段 2 与阶段 3 已完成。本地 `llama-server --parallel 2` 已加载 `Qwen3.5-0.8B` Q8_0，Slot 0 / Slot 1 真模型联调通过。5 个决策模型已由 `node src/train_phase2.mjs` 在真实 `assets/motion/` 轨迹上复现训练并导出到 `models/decision/`。运行时默认加载 `codes.bin` / `idle.bin` / `trajectories/*.bin`，`/api/health` 与 `/api/state` 暴露 `assetMode` 与 `weightsMode`；双脚支撑检测基于 53 骨 FK。阶段 4 已完成网关切到 Needle R6、演示页联调和 12 分钟长稳；仓库内没有真实 `.vrm` 文件，演示页使用内置程序化人偶。

---

## 阶段总览

```mermaid
flowchart LR
    P1["阶段 1：推理引擎与 Qwen 0.8B 联调"] --> P2["阶段 2：动作决策层模型训练"]
    P2 --> P3["阶段 3：真实资产、FK 支撑与工程补全"]
    P3 --> P4["阶段 4：实机演示与验收"]
```

---

## 阶段 1：安装模型和推理引擎，跑通真本地 Qwen 0.8B 端到端联调

### 目标
在本地启动 `llama-server --parallel 2` 加载 `Qwen3.5-0.8B`（GGUF 量化版），让 [src/semantic/llm_client.mjs](../src/semantic/llm_client.mjs) 的 Slot 0 / Slot 1 双 KV Cache 槽位真正命中模型推理，完成“输入中文 → Slot 0 意图 → 防火墙 →（仅 `chat` 时）Slot 1 回复/情绪 → 网关返回 → 演示页驱动”的端到端链路。

### 具体任务
1. **安装推理引擎**：
   - 编译或安装 `llama.cpp`（取得 `llama-server`），按本机 GPU/CPU 环境确认 CUDA / Vulkan / CPU 后端。
   - 验证版本与 `--parallel`、`id_slot`、`cache_prompt`、`response_format.schema` 参数支持情况。
2. **下载与放置模型**：
   - 获取 `Qwen3.5-0.8B` GGUF 权重（建议先用 `Q4_K_M` 或 `Q8_0` 对比延迟与 JSON 稳定度），放入本地模型目录并确保加入 `.gitignore`。
   - 启动命令示例：
     ```bash
     llama-server -m ./models/llm/Qwen3.5-0.8B-Q4_K_M.gguf --parallel 2 --host 127.0.0.1 --port 8080 -c 4096
     ```
3. **补齐启动与网关入口脚本**：
   - 新增可独立运行的网关启动入口（例如 `src/start_gateway.mjs`），默认监听 `127.0.0.1:8769`，并在 [src/gateway/lifecycle.mjs](../src/gateway/lifecycle.mjs) 接入真实健康探测、预热请求（Slot 0/1 各预热一次）与空闲释放策略。
4. **端到端联调与指标记录**：
   - 分别测试：`command`（举左手/双手挥手）、`release`（放下/休息）、`chat`（打招呼/表达情绪）、`unsupported`（后空翻等越界动作）。
   - 关闭规则兜底（`enableRuleFallback: false`）复测一次，确认：
     - JSON Schema 合法率 ≥ 99%（Slot 0 `temperature=0.1, seed=13`）；
     - `command` / `release` / `unsupported` 模式下 `slot1Called === false`；
     - 记录 Slot 0 与 Slot 1 的首字/整包延迟、显存/内存占用与 KV Cache 复用效果。

### 验收标准
- `enableRuleFallback: false` 模式下，演示页切换至 `本地 LLM Hook (:8769)` 后 4 类指令全部由真模型返回并通过防火墙。
- 无 `CORS` 报错、无 JSON 解析失败崩溃。

### 阶段 1 落地记录
- 推理引擎：官方 `llama.cpp` CUDA 12.8 预编译包 `b13501`，本机 `127.0.0.1:8081`（8080 已被其他服务占用）。
- 权重：`models/llm/Qwen3.5-0.8B-Q8_0.gguf`（sha256 `49738991d8d1441056f9048043a518bf61ff8c83bb51eed9b621358f7797da30`）；另备 `Q4_K_M`（sha256 `bd258782e35f7f458f8aced1adc053e6e92e89bc735ba3be89d38a06121dc517`）。
- 启动：`node src/start_llama.mjs` + `ENABLE_RULE_FALLBACK=false node src/start_gateway.mjs`；验收脚本 `node src/test_phase1_e2e.mjs`。
- 结果：Slot 0 JSON Schema 合法率 `20/20 = 100%`；`command` / `release` / `unsupported` 均 `slot1Called === false`；演示页 4 类指令均显示“已连接本地 LLM (:8769)”。详细延迟 / 显存 / KV Cache 见本地 `docs/phase1-metrics.json`。

---

## 阶段 2：动作决策层模型训练

### 目标
为 [src/decision/](../src/decision/) 中的 5 个轻量决策组件产出可复现的训练脚本、数据集管线与真实导出权重（JSON / 二进制），替代当前确定性随机初始化权重。

### 待训练模型清单

| 模块 | 对应源码 | 规格 | 训练数据与目标 |
| :--- | :--- | :--- | :--- |
| 底座原型转移模型 | [body_transition.mjs](../src/decision/body_transition.mjs) | 1 层 MLP，**28,080** 参数（`97 → 192 → 48`） | 连续动作切分后的 48 类原型 token 序列；交叉熵预测下一 token，推理期叠加接缝角距惩罚与防重复系数 |
| 自发朝向模型 | [heading_model.mjs](../src/decision/heading_model.mjs) | 岭回归，**205** 参数 | 前后 token、当前 yaw 与历史角速度 → `0.25s` 后目标朝向 `(sin, cos)` 与相对角速度；L2 正则岭回归 |
| 底座行为策略 | [base_policy.mjs](../src/decision/base_policy.mjs) | 1 层 MLP，**1,103** 参数（`18 → 32 → 15`） | 上次状态 + 休息/说话/活动强度 → 15 状态概率（chat / 13 idle / activity） |
| 局部技能与周期选择器 | [skill_selector.mjs](../src/decision/skill_selector.mjs) | 小型 MLP，各 **3.9k – 15k** 参数 | 目标语义 + 21 主干骨 126 维姿态/角速度 → 同类片段 ID 与重复周期 `[1, 2, 3, 4]` |
| AR(4) 角速度先验 | [ar4_prior.mjs](../src/decision/ar4_prior.mjs) | AR(4)，**905** 参数 | 连续角速度滑窗回归，低置信度时作为平滑先验 |

### 具体任务
1. 整理训练/验证数据集（统一 20Hz / 53 骨坐标系与旋转矢量编码，按序列划分训练/验证集避免泄漏）。
2. 编写离线训练与评估脚本，输出：
   - 验证集 Top-1/Top-3 准确率、困惑度（转移/策略模型）；
   - yaw 角度 RMSE（朝向岭回归与 AR(4)）；
   - 片段接缝平滑度与周期匹配准确率（技能选择器）。
3. 导出统一权重格式（含 `modelType`、`inDim`、`hiddenDim`、`outDim`、`paramCount`、`skeletonHash`、`version` 元数据），便于第 5 层启动时做硬校验。

### 验收标准
- 每个模型均可由单一脚本复现训练并导出权重 JSON。
- 参数量与 `ARCHITECTURE.md` 规格一致，加载时通过维度与哈希校验。

### 阶段 2 落地记录
- 数据集：`src/training/dataset.mjs` 生成 40 条 `20Hz / 53 骨 / 178 维` 序列，按序列 32/8 划分训练与验证。阶段 2 当时用同一协议下的合成序列完成可复现训练闭环；阶段 3 已改为从 `assets/motion/` 真实轨迹采样并重训。
- 训练入口：`node src/train_phase2.mjs`；验收：`node src/test_phase2.mjs`。
- 权重：`models/decision/{body_transition,heading,base_policy,skill_selector,ar4_prior}.json`，字段含 `modelType`、`inDim`、`hiddenDim`、`outDim`、`paramCount`、`skeletonHash`、`version`。
- 规格：转移 28,080、策略 1,103、朝向 205、技能选择器 8,032 + 4,034、AR(4) 905。
- 验证集：转移 Top-1 `0.7102` / Top-3 `0.983` / 困惑度 `1.8952`；策略 Top-1 `1.0`；朝向 yaw RMSE `0.007614`；技能片段与周期 Top-1 均为 `1.0`；AR(4) 速度 MSE `0.000877`，优于 persistence。详细数字见 `docs/phase2-metrics.json`。
- 运行时：`createAvatarEngine()` 默认加载上述权重，`/api/health` 暴露 `weightsMode: "real"`。

---

## 专项演进：意图编码器（方案二 / 方案三）

当前代码已落地 **方案一（确定性拼装，零训练，24 维定长向量）** 于 [src/decision/intent_encoder.mjs](../src/decision/intent_encoder.mjs)（`part`/`side`/`action`/`height` one-hot + 13 情绪二维 VA 坐标 + 4 项线性归一化数值 + 4 位存在标志位）。后续随动作库与数据规模增长按以下两步演进：

### 方案二：语义查表拼接（类似 HAST-SEC 的 `texts.bin`）
- **触发时机**：动作库从当前白名单扩展到数十~数百个动作短语时。
- **离线构建**：
  1. 收集全部标准动作短语/描述；
  2. 用轻量中文 Embedding 模型编码后，经 **PCA / SVD** 降维到 `16–32` 维并做 **L2 归一化**；
  3. 导出定长二进制表 `texts.bin`（Float32）、`actionKey → 行号` 索引 JSON 以及 **固定 PCA 投影矩阵**（后续新增动作必须复用同一组基，避免旧向量旋转漂移）。
- **运行时拼接**：仅将方案一中的 `[7..10] action one-hot` 槽位替换为 `texts.bin` 查表向量，继续保留 `side`、`height`、VA 情绪、归一化数值与存在标志位。
- **验收标准**：
  - 实时 20Hz 进程不加载 Embedding 模型，仅做内存查表；
  - 新增动作名时不改变输入向量长度与下游 MLP 输入层维度。

### 方案三：轻量投影网络（对齐投影）
- **触发时机**：积累足够多成对的“意图 + 当时姿态 → 最优动作片段/周期”数据之后。
- **网络结构**：在方案一/二产出的定长向量后接一层极小投影头：`Linear(inDim, 32)`（或 `Linear → GELU/ReLU → Linear`）+ `LayerNorm / L2Norm`，将离散/连续/语义异构特征映射到与动作特征对齐的统一潜空间。
- **训练方式**：可采用对比学习（InfoNCE / Cosine 相似度）或直接挂在 [skill_selector.mjs](../src/decision/skill_selector.mjs) 前端端到端联合训练。
- **验收标准**：
  - 相比方案一/二，在验证集上的片段选择准确率或接缝平滑度有可量化提升；
  - 未积累成对数据前不启用随机投影，避免破坏原有正交与 VA 连续结构。

---

## 阶段 3：补齐真实动作资产、权重加载、双脚 FK 支撑与工程完善

### 目标
用真实数据与真实运动学约束替换原型期占位实现，并将仓库补齐为可安装、可测试、有清晰许可声明的完整工程。

### 具体任务
1. **补齐真实动作资产（`.bin` 或 `.vrma`）**：
   - 按 `20Hz / 53 骨 / 178 维` 规范准备或转换：
     - 底座 `codes.bin`（`48 × 80 × 178` Float32）
     - 待机 `idle.bin`（13 段）
     - 局部动作 `trajectories/*.bin`（举手、挥手等，附带 JSON 元数据：起止帧、`boneMask`、`skeletonHash`）
   - 若引入 `.vrma` 资产，编写转换/重采样脚本统一对齐到 20Hz 53 骨协议。
   - 补全 `idle.bin` 加载方法与权重加载器（对应 [src/assets/trajectory_store.mjs](../src/assets/trajectory_store.mjs) 与 `src/decision/*`）。
2. **显式 fallback 语义改造**：
   - 将当前的合成正弦波轨迹（`initSyntheticDefaults`）和确定性随机 MLP 权重（`createDeterministicMLP`）从“静默默认”改为**缺资产时的显式 fallback**。
   - 启动与加载时明确记录告警日志并暴露状态字段（如 `assetMode: "real" | "fallback"`、`weightsMode: "real" | "fallback"`），在 `/api/health` 与 `/api/state` 中可见。
3. **补上真正的双脚 FK 支撑检测**：
   - 在 [src/motion/constraints.mjs](../src/motion/constraints.mjs) 中，基于 53 骨静息骨长（`hips → upperLeg → lowerLeg → foot → toes`）实现真实前向运动学（FK），计算左右脚世界空间位置、脚底离地高度与水平滑移速度。
   - 用真实左右脚接触权重与支撑点高度误差替换当前仅基于 `rootPos[1]` 的简化 `detectSupportContact()`，并同步更新约束求解目标。
4. **工程规范补齐**：
   - 新增根目录 `package.json`（声明 ESM、`engines.node`、常用 `scripts`：`start`、`test`、`test:smoke`、`lint` 等）。
   - 新增 `LICENSE`（明确项目自身代码协议，并与第三方参考/依赖及模型资产协议区分开）。
   - 新增核心单元测试（使用 Node 内置 `node:test` 保持零依赖）：
     - 四元数代数（归一化、mul、log/exp 互逆、slerp、测地线角距）；
     - 接缝三次 Hermite 衰减与五次缓动包络边界值；
     - 切空间临界阻尼平滑器收敛性与无发散检查；
     - 防火墙白名单过滤与数值边界钳位；
     - 资产元数据与骨架哈希硬校验；
     - 双脚 FK 计算与支撑脚切换/回退逻辑。

### 验收标准
- 挂载真实资产与权重时，`assetMode === "real"` 且 `weightsMode === "real"`；缺失时明确输出 fallback 告警且不静默伪装。
- `detectSupportContact()` 使用真实 FK 脚部位置检测滑步与着地。
- `npm test` 与 `npm run test:smoke` 全部通过。

### 阶段 3 落地记录
- 资产：`node src/build_motion_assets.mjs` 生成本仓库自有 `assets/motion/`，含 `codes.bin`（`48 × 80 × 178`）、`idle.bin`（13 段 × 60 帧）以及举手/挥手 `trajectories/*.bin` 与 JSON 元数据（起止帧、`boneMask`、`skeletonHash=86a08bdbb765ec49`）。HAST-SEC 参考库为非商业许可且骨骼顺序不同，不入库；本地可选 `node src/convert_assets.mjs --from-hast` 仅供研究转换。
- 加载：`TrajectoryStore.loadFromDirectorySync()` 同步读取真实资产；`createAvatarEngine()` 默认挂载该目录。缺资产或校验失败时 `console.warn` 并设置 `assetMode: "fallback"`。
- 权重：缺失时同样告警并设置 `weightsMode: "fallback"`。`/api/health` 与 `/api/state` 同时返回 `assetMode` 与 `weightsMode`。
- FK：`src/motion/fk.mjs` 按静息骨长计算 53 骨世界坐标；`detectSupportContact()` 用左右脚底高度与水平位移判定着地、支撑切换与滑步。约束求解按支撑脚高度误差修正根位移。
- 工程：根目录 `package.json`、`LICENSE`（MIT，并区分 HAST-SEC / llama.cpp / Qwen 协议）、`test/*.mjs`（`node:test`）。
- 验收：真实资产与权重下 `assetMode === "real"` 且 `weightsMode === "real"`；`npm test`、`npm run test:smoke`、`npm run lint` 通过。决策模型已在真实轨迹上重训，指标见 `docs/phase2-metrics.json`。

---

## 阶段 4：实机演示与验收

### 目标
在目标运行环境完成端到端实机联调、稳定性压测与可对外展示的演示闭环。

### 演示与检查清单
1. **启动流程演练**：
   - 启动 `llama-server --parallel 2`（加载 Qwen3.5-0.8B）；
   - 启动 MyFriend 网关（`127.0.0.1:8769`）；
   - 打开 `HAST-SEC 风格解耦动作引擎 · 实时交互演示.html`，加载真实 `.vrm` 模型并切换至 `本地 LLM Hook (:8769)`。
2. **核心场景演示脚本**：
   - 自然待机与自发朝向微调（观察 10Hz / 15s 遥测曲线平稳）；
   - 单手/双手指令控制（验证“举左手”“挥右手”“放下休息”丝滑过渡且 `slot1Called === false`）；
   - 多轮中文闲聊（验证回复自然、13 种情绪切换与伴随挥手）；
   - 越界/不支持指令（验证防火墙拦截与安全提示）；
   - 中断/抢占（快速连续发送两条指令，验证旧请求失效、姿态无跳变）。
3. **长稳与性能验收**：
   - 连续运行 10~15 分钟，统计帧率、求解轮数、`fallbackCount`、Slot 0/1 平均与 P95 延迟、内存/显存是否泄漏。
   - 录制演示视频或截图，归档问题清单与下一版本迭代项。

### 验收标准
- 实机连续演示无崩溃、无明显滑步/抖动/穿帮，`fallbackCount` 保持接近 0。
- 对外演示环境可按 README 步骤在 5 分钟内复现启动。

### 阶段 4 落地记录
- 启动：`llama-server` 在 `127.0.0.1:8081` 加载 `Qwen3.5-0.8B-Q8_0`；网关默认 Needle 权重为 `/var/tmp/needle-runs/r6/myfriend_20l.cact`。
- 演示页：默认 Needle 通路完成「举起左手」「挥右手」「放下休息」；连续指令可抢占；「Needle + 本地模型」下闲聊升级 Slot 1，越界句在未连接本地模型时不执行动作。
- 冻结集经 live 网关回放：120/120，拒识误触发 0，P95 83.6 ms。
- 长稳：12 分钟、1513 次混合请求、错误 0；`fallbackCount` 全程 0；请求 P50 53.7 ms、P95 282.7 ms（含闲聊升级）；GPU 显存稳定在约 1200 MiB。
- 仓库内未找到真实 `.vrm`，演示使用内置程序化人偶。未录制演示视频。
