# MyFriend “演员外包公司”整体演进计划书（AGENCY_PLAN）

> 核心定位：**平台只负责“接单、调度、资源池对接与轻量展示”，不包办演员的私有资产生产。**  
> 任何第三方用户只需按标准合同（`actor.json`）导入自己的 `VRM` / `.bin` / `MLP 权重` / 声明式解析配置，再在扁平配置文件里声明多套模型池、TTS、并发上限与有序路由规则，即可把演员接入并真正进入“接单工作”状态。

---

## 1. 目标与非目标

### 目标（做什么）
1. **多资源池与并发控制**：快思考、慢思考、TTS、意图解析器均支持配置多个实例，各自拥有 `allowConcurrent` / `maxConcurrency` / `timeoutMs` / `enabled` 与健康状态。
2. **演员资产包与多版本**：按 `actors/<actor_id>/<version>/` 管理演员，支持同演员多版本共存、按任务锁定版本（Pin）、启动前 Preflight 校验。
3. **可解释的有序路由**：支持按演员、版本、操作类型、标签与池空闲状态匹配目标实例及 `fallback` 链，并提供 Dry-run 诊断（`explain`）。
4. **真正的“派活 / 工作态”与双执行通道**：
   - **内部资产展示（主进程托管）**：列表缩略图**不占用**并发名额；点击进入**资产详细页**的实时展示走主进程，默认占用 **1 个并发名额**，生命周期由主进程负责（关闭/切走/断连即释放）。
   - **外部程序调用（独立进程移交）**：主程序完成声明检测与资源分配、更新状态后，**拉起独立子进程并移交连接句柄给外部程序**；主进程定期验证存活，外部程序负责主动销毁，独立进程内部自带超时检测自动销毁。
5. **轻量展示台**：在现有 `实时交互演示.html` 基础上扩展轻量管理面板，展示花名册、校验灯号、工位态、并发水位、路由命中结果与 3D/TTS 试演。

### 非目标（明确不做）
- 不做重型 3D / 动作 / 权重编辑器，不做节点连线工作流平台。
- 不做任意脚本 DSL 路由引擎（只做可预测、可解释的 First-Match 有序规则表）。
- 不默认执行第三方演员包里的任意 JS/Python 代码（声明式配置默认放行，自定义可执行代码默认禁止）。
- **不替外部程序托管或注入演员提示词**：给快/慢思考模型的提示词属于外部资产，由本项目和外部程序各自维护。

---

## 2. 目标架构

```mermaid
flowchart TB
    Caller["外部程序 / 演示页 / 本地输入"]

    subgraph Agency["MyFriend 演员外包公司 (调度宿主)"]
        Dispatch["Job Dispatcher (派活 / 版本 Pin / 状态回执)"]
        Router["Ordered Router (First-Match + Fallback 链 + Explain)"]

        subgraph Pools["资源池 (带并发信号量与超时)"]
            FastPool["快思考池 (needle / qwen-0.8b / rule)"]
            SlowPool["慢思考池 (llama-4b / openai-compat / none)"]
            TTSPool["TTS 池 (edge-tts / local / none)"]
            EncPool["意图解析器池 (24d / texts-bin / actor-declarative)"]
        end

        subgraph Registry["演员花名册 (Preflight 校验 + 多版本)"]
            A1["actors/default/1.0.0 (idle | valid)"]
            A2["actors/alice/1.2.0 (working | valid)"]
            A3["actors/bob/0.9.0 (idle | degraded)"]
        end

        Runtime["主进程执行底座 (内部详情预览: 占 1 并发名额，主进程托管生命周期)"]
        Worker["独立演员进程 (外部调用: 主进程检测/拉起/心跳，外部销毁，内部超时自毁)"]
    end

    UI["轻量展示台 (缩略图 0 名额 | 详情页 1 名额 | 花名册/并发水位)"]

    Caller -->|POST /api/jobs (声明调用)| Dispatch
    Dispatch --> Router
    Router -->|选定实例 & 槽位| Pools
    Dispatch -->|锁定 actor@version 工位| Registry
    Dispatch -->|内部详情预览| Runtime
    Dispatch -->|检测+分配后 spawn 并移交句柄| Worker
    Worker -.->|直接服务外部程序 / 定时心跳| Caller
    Dispatch -.->|定期存活验证 & 异常回收| Worker
    Pools --> Runtime
    Pools --> Worker
    Runtime -.->|Receipt / JobEvent / StateSnapshot| Caller
    UI -->|缩略图列表 (不占名额)| Registry
    UI -->|打开/关闭详情页 (占/放 1 名额)| Runtime
```

### 2.1 双执行通道生命周期对比

| 通道 | 适用场景 | 并发名额 | 进程归属 | 销毁责任 | 提示词归属与生命周期 | 兜底回收 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **缩略图浏览** | 内部资产列表静态预览 | **0（不占用）** | 主进程静态资源 | 无状态 | 无 | 无需回收 |
| **内部详情展示** | 点击资产进入详细页实时预览/试演 | **默认占用 1 个** | **主进程** | **主进程**（关闭详情页/切走/断连即释放） | **本项目负责**，生命周期严格绑定该详细展示页面（打开加载、关闭销毁） | 前端心跳超时自动释放 |
| **外部程序调用** | 外部程序声明调用某“演员” | **按声明与池上限占用** | **独立子进程（Worker）** | **外部程序主动销毁** | **外部程序自主负责**；主进程 `spawn` 初始化子进程时**严禁注入项目内部提示词** | 主进程定期存活验证 + **子进程内部超时自动销毁** |

```mermaid
sequenceDiagram
    participant Ext as 外部程序
    participant Main as 主进程 (Agency)
    participant Pool as 资源池 / 花名册
    participant W as 独立演员进程 (Worker)

    Ext->>Main: 提交演员调用声明 (actor@version + 资源需求)
    Main->>Pool: Preflight 校验 + 路由 + 预占资源槽位
    Main->>Pool: 更新状态为 working (owner=external_worker)
    Main->>W: spawn 独立进程 (注入资产配置 + 超时自毁阈值；禁止注入内部提示词)
    W-->>Main: ready (pid + endpoint/token)
    Main-->>Ext: 移交句柄 (worker_endpoint, session_token, ttl_ms)

    loop 正常运行期
        Ext->>W: 直接交互 / 派发任务
        Main->>W: 定期存活验证 (Heartbeat / Ping)
    end

    alt 外部程序正常结束
        Ext->>W: 销毁请求 (或调用主进程 release)
        W-->>Main: exiting 通知
    else 独立进程内部超时
        W->>W: idle/TTL 超时触发自毁
    else 进程崩溃 / 心跳失联
        Main->>Main: 判定 dead 并强清残留进程
    end
    Main->>Pool: 回收并发名额与工位锁，恢复 idle
```

---

## 3. 四份最小核心契约

### 3.1 平台配置：`myfriend.config.json`（资源池 + 全局开关）

```json
{
  "schema_version": "1.0",
  "active_actor": "default@1.0.0",
  "security": {
    "allow_custom_code": false,
    "actors_root": "./actors"
  },
  "pools": {
    "fast": [
      { "id": "needle-r6", "type": "needle", "enabled": true, "allowConcurrent": false, "maxConcurrency": 1, "timeoutMs": 300, "tags": ["local", "reflex"] },
      { "id": "qwen-0.8b", "type": "llama", "enabled": true, "allowConcurrent": true, "maxConcurrency": 2, "timeoutMs": 2000, "url": "http://127.0.0.1:8081", "tags": ["local", "chinese"] }
    ],
    "slow": [
      { "id": "cloud-gpt", "type": "openai-compat", "enabled": false, "allowConcurrent": true, "maxConcurrency": 4, "timeoutMs": 15000, "apiKeyEnv": "OPENAI_API_KEY", "tags": ["cloud", "complex"] },
      { "id": "qwen-4b-local", "type": "openai-compat", "enabled": true, "allowConcurrent": true, "maxConcurrency": 2, "timeoutMs": 10000, "url": "http://127.0.0.1:30000/v1", "tags": ["local", "complex"] }
    ],
    "tts": [
      { "id": "edge-zh", "type": "edge-tts", "enabled": true, "allowConcurrent": true, "maxConcurrency": 2, "timeoutMs": 8000, "voice": "zh-CN-XiaoxiaoNeural" }
    ],
    "encoder": [
      { "id": "det-24d", "type": "deterministic-24d", "enabled": true, "allowConcurrent": true, "maxConcurrency": 16, "timeoutMs": 50 }
    ]
  }
}
```

> 密钥约束：云端 Provider 只允许写 `apiKeyEnv`（环境变量名），配置文件中禁止出现明文密钥。

### 3.2 演员入职合同：`actors/<actor_id>/<version>/actor.json`

```json
{
  "schema_version": "1.0",
  "actor_id": "default",
  "version": "1.0.0",
  "display_name": "Default Companion",
  "skeleton_hash": "86a08bdbb765ec49",
  "sample_rate_hz": 20,
  "assets": {
    "vrm": "avatar.vrm",
    "motion_manifest": "motion/manifest.json",
    "decision_weights": "decision/",
    "ik_profile": "ik/profile.json"
  },
  "intent_parser": {
    "mode": "pool",
    "pool_id": "det-24d",
    "overrides": {
      "aliases_file": "parser/aliases.json"
    }
  },
  "defaults": {
    "tts_voice": "zh-CN-XiaoxiaoNeural",
    "preferred_tags": ["local"]
  },
  "capabilities": {
    "actions": ["raise_arm", "wave", "release_pose"],
    "expressions": 13,
    "lip_sync": true,
    "ik": {
      "enabled": true,
      "primitives": ["reach", "grasp", "release", "look_at", "jump_catch"],
      "grip_presets": ["cylinder", "pinch", "power", "ball", "open"]
    }
  }
}
```

> 说明：`actor.json` **不包含**给快/慢思考模型的系统提示词或角色人设提示词；提示词属于外部资产，由内部详情页或外部调用方各自持有并传入。  
> **IK 属于演员资产**：不同身高、臂长、腿长和手指比例的演员，其骨长偏移、关节限位、握持预设（`grip_presets`）、重心补偿参数与跳跃能力上限均随演员包存放在 `ik/profile.json`，由平台统一加载并在 Preflight 阶段校验。

### 3.3 有序路由表：`routes.json`（First-Match + Fallback 链）

```json
{
  "schema_version": "1.0",
  "rules": [
    {
      "id": "reflex-short-cmd",
      "match": { "operation": "command", "complexity": "low" },
      "select": {
        "fast": ["needle-r6", "qwen-0.8b"],
        "slow": [],
        "tts": [],
        "encoder": ["det-24d"]
      }
    },
    {
      "id": "complex-chat-default",
      "match": { "operation": "chat" },
      "select": {
        "fast": ["qwen-0.8b"],
        "slow": ["qwen-4b-local", "cloud-gpt"],
        "tts": ["edge-zh"],
        "encoder": ["det-24d"]
      }
    }
  ],
  "default": {
    "fast": ["qwen-0.8b"],
    "slow": ["qwen-4b-local"],
    "tts": ["edge-zh"],
    "encoder": ["det-24d"]
  }
}
```

> 路由器必须提供 **`explain(request)`**：返回命中的规则 ID、候选列表、每个候选跳过的原因（如 `disabled` / `pool_full` / `tag_mismatch`）以及最终选定的实例。

### 3.4 状态模型（严格拆分“健康态”与“工位态”）

每个 `actor@version` 同时维护两个正交字段：
- **`health`（资产可用态）**：`valid`（全通过） | `degraded`（缺失部分可选资产、显式 fallback） | `invalid`（校验失败，**禁止接单**）
- **`work_state`（工位运行态）**：`idle` | `working` | `busy` | `cooldown`

处于 `working` 时，附加占用与移交元数据（便于主进程托管与存活性巡检）：
```json
{
  "owner_type": "internal_preview", // 或 "external_worker"
  "job_id": "job_20261226_0001",
  "worker_pid": null,               // 外部调用时记录独立子进程 PID
  "worker_endpoint": null,          // 移交给外部程序的通信端点
  "last_heartbeat_ms": 1766740000000,
  "auto_destroy_ms": 60000          // 独立进程内部超时自毁阈值
}
```

资源池实例同样维护：`enabled`、`active`、`maxConcurrency`、`queueDepth`、`lastError`、`lastLatencyMs`。

---

## 4. 分阶段实施计划

| 阶段 | 核心目标 | 主要产出 | 验收标准 | 预计工期 |
| :--- | :--- | :--- | :--- | :--- |
| **Phase 0**<br>契约冻结与兼容迁入 | 将现有默认资产收编为首个演员包，做到“零行为变化” | `myfriend.config.example.json`、`routes.example.json`、`actors/default/1.0.0/actor.json` | 现有 `npm test` / `test:smoke` / `test:edge` / `127.0.0.1:8769` 全部保持通过 | 1 天 |
| **Phase 1**<br>资源池与演员花名册 | 实现多模型池并发信号量、演员多版本扫描与 Preflight 校验 | `src_vrm/agency/config.mjs`、`pools.mjs`、`actor_registry.mjs`、`preflight.mjs` | 并发超限能精确排队或返回 `busy`；缺失/错哈希演员标 `invalid`/`degraded` 且拒绝接单；支持同演员双版本共存 | 2–3 天 |
| **Phase 2**<br>有序路由器与 Explain | 实现 First-Match 路由、`fallback` 链与 Dry-run 诊断接口 | `src_vrm/agency/router.mjs`、`POST /api/route/explain` | 命中规则、池满降级、无可用实例均能返回清晰解释链；无死循环重试 | 1–2 天 |
| **Phase 3**<br>双通道执行与独立进程移交 | 外部请求升级为“检测→分配→拉起独立进程并移交”；内部详情页走主进程并占 1 名额 | `src_vrm/agency/dispatcher.mjs`、`worker_host.mjs`、`POST /api/jobs`、`DELETE /api/jobs/:id`、`GET /api/actors`、`GET /api/pools` | 缩略图 0 名额、打开详情页占 1 名额并由主进程回收；外部调用生成独立 Worker 并移交句柄，验证 **主动销毁 / 内部超时自毁 / 主进程心跳失联回收** 三条退出路径，且 **Worker 启动参数/环境变量不含任何项目内部提示词** | 3–4 天 |
| **Phase 4**<br>轻量展示台（含轻量剧场） | 在演示页集成资产缩略图列表（0 名额）、详情页实时预览（占 1 名额）、工位/Worker 监控以及**内置轻量剧场** | 扩展 `实时交互演示.html`（花名册 + 校验灯 + 并发水位 + 工位态 + Worker PID/心跳 + 路由诊断 + 轻量剧场交互事件如落下气球） | 列表浏览不占并发；点击详情页并发 `+1`、关闭立即 `-1` 且同步销毁绑定提示词；剧场内正常状态走 `.bin + MLP`，遇到泛化事件（如气球下落）能协同完成 **`.bin + MLP` 兴奋表情/情绪 + 轻量 IK 跳跃/重心变化/抓握** | 2–3 天 |
| **Phase 5**<br>手部与全身 IK 升级并资产化 | 在原有结构优化完成后，升级 `arm_ik.mjs` 并将 IK 正式纳入演员资产（`ik/profile.json`） | `src_vrm/motion/arm_ik.mjs` 升级（`approach_dir` 多段路径、腰胸/重心 COM 补偿、跳跃起落缓冲、`grip_presets`）、`actors/default/1.0.0/ik/profile.json`、IK 单元测试 | **`.bin + MLP` 风格底座与 IK 残差平滑叠加**（不再二选一绕开 MLP）；换不同身高/臂长演员只需替换 `ik/profile.json`；剧场气球下落场景无拉骨/穿地/悬空跳变 | 2–3 天 |

---

## 5. 关键风险与安全红线

1. **禁止热覆盖在岗版本**：正在 `working` 的 `actor@version` 只允许完成或被抢占取消，新请求才能切到新版本（Session / Job 级别 Pin）。
2. **禁止默认执行第三方代码**：演员自带的意图解析器默认仅支持声明式 JSON（别名表、白名单、正则、`texts.bin`、MLP 权重）；可执行脚本必须受 `security.allow_custom_code: true` 显式门控且建议隔离至子进程。
3. **路径穿越防护**：所有 `actor.json` 中引用的相对路径必须在 `actors/<actor_id>/<version>/` 根目录内校验（`resolve` 后检查前缀）。
4. **密钥隔离**：云端 LLM / TTS 只通过 `apiKeyEnv` 从环境变量读取密钥。
5. **保持零重依赖与可回退**：调度层继续保持纯 ESM Node.js，不引入数据库或重型配置框架；配置缺失时使用内置默认配置直接可跑。
6. **防僵尸进程与孤儿槽位**：外部调用的独立 Worker 必须同时具备 **① 外部主动销毁接口、② 主进程定期存活探活与死进程回收、③ Worker 内部 idle/TTL 超时自毁** 三重保险；主进程退出时（`SIGINT` / `SIGTERM`）统一清理仍存活的子进程。
7. **内部预览与外部派活名额隔离可控**：详情页实时展示默认占用 1 个并发名额，且当前端标签页关闭或断连超时时由主进程自动回收，避免用户忘记关详情页导致外部长期 `busy`。
8. **提示词资产隔离与禁止注入**：演员给快/慢思考模型的提示词属于外部资产，由本项目详情页与外部程序各自负责。本项目的提示词生命周期严格跟随绑定的详细展示页面（关闭即销毁，不驻留全局共享态）；主进程 `spawn` 外部调用的独立子进程时，**严禁将项目内部的任何系统/人设/few-shot 提示词注入子进程**（包括启动参数、环境变量、初始化 IPC 载荷）。

---

## 6. 与现有仓库的衔接映射

| 现有模块 | 在“演员外包公司”中的角色 | 改动量 |
| :--- | :--- | :--- |
| [src_vrm/protocol/](../src_vrm/protocol/)（`NeuralHub` / `LockManager` / `StateStore`） | 底层工位锁、回执总线与低频语义快照 | 复用，几乎不改 |
| [src_vrm/edge/](../src_vrm/edge/)（`EdgeRuntime` / `EdgeServer`） | 零 LLM 自治执行底座（含 `AbortSignal` + Watchdog） | 复用，接 Job 执行句柄 |
| [src_vrm/brain/](../src_vrm/brain/)（`BrainService`） | 大脑调用适配器，挂载为 `slow` / `fast` 池中的 Provider | 轻封装 |
| [src_vrm/tts/](../src_vrm/tts/)（`edge_tts_adapter.mjs`） | 挂载为 `tts` 池中的默认 Provider | 轻封装 |
| [src_vrm/decision/](../src_vrm/decision/)（`intent_encoder.mjs` / `weight_io.mjs`） | 挂载为 `encoder` 池默认实现与演员权重校验器 | 轻封装 |
| [src_vrm/assets/](../src_vrm/assets/)（`TrajectoryStore` / `skeletonHash`） | 演员 Preflight 校验核心依据 | 复用 |
| [src_vrm/motion/arm_ik.mjs](../src_vrm/motion/arm_ik.mjs) | Phase 5 升级为演员资产（`ik/profile.json`）：多段抓握、重心/跳跃补偿、作为 `.bin + MLP` 底座之上的 IK 残差层 | 升级 |
| `src_vrm/agency/`（**新增**） | `config` / `pools` / `actor_registry` / `preflight` / `router` / `dispatcher` | 新增 |

---

## 7. 下一步建议

审阅本计划书后，按顺序推进：**Phase 0**（落盘 `myfriend.config.example.json`、`routes.example.json`、`actors/default/1.0.0/actor.json`）→ **Phase 1–3**（资源池、多版本花名册、有序路由、双通道执行与独立 Worker 移交）→ **Phase 4**（详情页轻量展示台 + 内置轻量剧场）→ **Phase 5**（升级手部/全身 IK 并作为演员资产 `ik/profile.json` 接入气球下落等泛化交互）。
