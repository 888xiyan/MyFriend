# MyFriend 完整整体设计文档

> 核心理念：**一个大脑 + 一套协议 + 多种身体**  
> 将“语义理解 / 对话规划”与“底层动作 / 硬件执行”彻底解耦，让同一套核心神经中枢同时驱动 3D VRM 虚拟人、桌面机器人、小车、智能灯等异构终端，并在弱网、蓝牙、大小脑并行条件下保持确定性、安全性和“活人感”。

---

## 1. 设计原则

1. **彻底解耦**：大脑（本地/云端 LLM）只看低频语义快照、只吐统一意图信封，绝不接触四元数、电机 PWM、GPIO 或 BLE 特征值。
2. **不静默丢指令**：发生资源冲突、打断、幂等重复或状态过期时，仲裁层必须返回结构化回执（`busy`、`preempted`、`already_on`、`stale_state` 等），交由大脑自然接话。
3. **快慢双通路统一仲裁**：超轻量反射弧（Needle 3）与慢思考大脑共用同一套协议信封、同一个单调 `epoch` 与同一份资源锁表，绝不各自为政。
4. **物理安全边缘自治**：关节限位、速度上限、急停抢占、危险外设二次确认必须硬编码在边缘端防火墙，不依赖任何大模型自觉。
5. **单机先闭环，再扩硬件**：所有分布式问题（锁冲突、断连释放、陈旧状态、回执接话）先在单机上用“VRM + 虚拟灯”完整验证，再接真实蓝牙与外设。

---

## 2. 全局分层架构

```mermaid
flowchart TB
    User["用户 (文字 / 语音 / 快捷按钮)"]

    subgraph Brain["模型层 (大脑 - 可插拔)"]
        CloudLLM["云端 / 本地大模型 (慢路径: 复杂规划 / 闲聊 / 接话)"]
    end

    subgraph Reflex["翻译层 (反射弧)"]
        Needle["Needle 3 超轻量快路径 (短口语 → 严格 JSON)"]
        Encoder["encoder.mjs 确定性编码器 (JSON → 定长向量)"]
    end

    subgraph Hub["协议与仲裁层 (神经中枢)"]
        Router["路由与优先级仲裁 (epoch / seq / 置信度升级)"]
        LockMgr["层级资源锁与租约管理 (Lease / Watchdog / 幂等去重)"]
        ReceiptBus["结构化回执总线 (busy / preempted / already_on / ...)"]
    end

    subgraph State["记忆与状态层 (本体感觉)"]
        Snapshot["低频语义状态快照 (state_version / CAS)"]
        EventLog["事件与动作回写日志 (防止大小脑失忆)"]
    end

    subgraph Bodies["多种身体适配层 (Capability Manifest 注册)"]
        VRM["身体 A: VRM 虚拟人 (20Hz 求解 + 13 情绪)"]
        Lamp["身体 B: 智能灯 / 虚拟灯 (开关 / 亮度)"]
        Robot["身体 C: 桌面机器人 / 小车 (轮子 / 头部)"]
    end

    User --> Router
    Router -->|确定性短指令| Needle
    Router -->|复杂/否定/指代/闲聊| CloudLLM
    Needle -->|意图 JSON| LockMgr
    Needle -->|需连续控制| Encoder
    CloudLLM -->|意图 JSON| LockMgr
    LockMgr -->|CAS 校验 / 状态查询| Snapshot
    LockMgr -->|仲裁后指令| Bodies
    Bodies -->|状态变更 / 执行结果| ReceiptBus
    Bodies -->|低频事件| EventLog
    EventLog --> Snapshot
    Snapshot -->|双向同步摘要| CloudLLM
    ReceiptBus -->|receipt 事件 (禁默认重试)| CloudLLM
    ReceiptBus --> EventLog
    Encoder --> VRM
```

### 四大核心层职责边界

| 层级 | 拟人定位 | 输入 | 输出 | 明确禁止 |
| :--- | :--- | :--- | :--- | :--- |
| **模型层** | 大脑 | 用户文本、低频 `StateSnapshot`、结构化 `ReceiptEnvelope` | 统一意图 JSON 或自然语言回复（含情绪） | 禁止直接发硬件命令、禁止输出四元数/轨迹帧、禁止在收到 `receipt` 后无限重试 |
| **翻译层** | 反射弧 + 特征前端 | 短口语/语音、或严格 JSON | 快路径意图 JSON（Needle 3）；定长浮点向量（`encoder.mjs`） | 禁止跳过仲裁层直连身体；禁止硬猜含否定/指代的复杂句 |
| **协议与仲裁层** | 神经中枢 | 来自大脑/反射弧的 `CommandEnvelope`、各身体 `CapabilityManifest` | 放行给身体的指令、或返回给大脑的 `ReceiptEnvelope` | 禁止静默吞指令；禁止使用无租约永久锁 |
| **记忆/状态层** | 本体感觉 | 身体状态变更事件、反射弧与大脑的执行结果 | 带 `state_version` 的低频语义快照 | 禁止把 20Hz 高频关节/传感器流直接灌给大模型 |

---

## 3. 核心协议契约

所有跨层、跨网络/蓝牙的消息都使用同一套带版本号的 JSON 信封。

### 3.1 统一指令信封（`CommandEnvelope`）

```json
{
  "schema_version": "1.0",
  "cmd_id": "cmd_20261219_000184",
  "epoch": 42,
  "priority": "normal",
  "source": "brain",
  "target_body": "vrm_main",
  "resources": ["body.arms.right"],
  "operation": "command",
  "expected_state_version": 108,
  "ttl_ms": 3000,
  "idempotent": false,
  "payload": {
    "action": "wave",
    "side": "right",
    "height": "mid",
    "amplitude": 0.9,
    "speed": 1.0,
    "hold_ms": 2600,
    "delay_ms": 0
  }
}
```

字段约束：
- `cmd_id`：全局唯一 ID，用于弱网/BLE 重传幂等去重（仲裁层缓存近期窗口，如 60s）。
- `epoch`：单调递增代数；一旦出现急停或用户显式打断，`epoch` 自增，所有旧 `epoch` 在途结果立即作废返回 `preempted`。
- `priority`：`emergency`（急停，最高）> `user_interrupt`（用户新打断）> `normal`（普通指令）> `background`（待机/自发动作）。
- `ttl_ms`：使用**相对剩余时间**而非仅依赖墙上时钟 `busy_until`，规避手机、PC、单片机之间的时钟漂移。
- `expected_state_version`：可选 CAS 校验字段；对物理外设或高风险动作必填，状态版本不一致时拒绝执行并返回 `stale_state`。
- `idempotent`：标识动作是否幂等（如“开灯”为 `true`，“再往前走 1 米”为 `false`）。

### 3.2 统一回执信封（`ReceiptEnvelope`）

```json
{
  "schema_version": "1.0",
  "receipt_id": "rcpt_000319",
  "cmd_id": "cmd_20261219_000184",
  "target_body": "vrm_main",
  "status": "busy",
  "holder_cmd_id": "cmd_20261219_000181",
  "locked_resources": ["body.arms.right"],
  "remaining_ms": 1400,
  "state_version": 109,
  "retry_allowed": false,
  "reason": "right arm is executing wave"
}
```

标准回执状态枚举（`status`）：

| 状态 | 含义 | 大脑典型接话方向 |
| :--- | :--- | :--- |
| `accepted` | 已通过仲裁并获得锁，开始执行 | 正常执行或简短确认 |
| `completed` | 执行完毕并释放资源锁 | 可选补充完成反馈 |
| `busy` | 目标资源正被占用且当前指令优先级不足以抢占 | “正挥着呢，再等一秒多呀～” |
| `preempted` | 被更高优先级或新 `epoch` 指令抢占取消 | “好，先停下来听你的！” |
| `already_on` / `already_off` | 幂等设备已处于目标状态 | “灯早开着啦。” |
| `stale_state` | `expected_state_version` 不匹配（基于旧快照规划） | 重新读取最新快照后再决定 |
| `unsupported` | 目标身体的 `CapabilityManifest` 不支持该动作 | “我这台小车可没长手呀。” |
| `timeout` | 超过 `ttl_ms` 或设备失联超时 | “设备刚刚没回应，待会再试试？” |
| `safety_blocked` | 被边缘防火墙硬件/安全规则拦截 | 明确说明安全原因 |

> **防死循环硬约束**：回执通过独立的 `receipt` 事件通道送回大脑，默认 `retry_allowed: false`。大脑收到回执后的默认职责是**生成自然接话**，而非自动重发相同指令；协议层同时强制限制同一 `cmd_id` 语义链自动重规划最多 `0~1` 次。

### 3.3 身体能力清单（`CapabilityManifest`）

每个身体上线连接时向神经中枢注册自己的能力描述，大脑提示词与仲裁规则均由它动态驱动：

```json
{
  "body_id": "vrm_main",
  "body_type": "vrm_avatar",
  "transport": "local_http",
  "resources": {
    "body.whole": { "contains": ["body.arms", "body.legs", "body.head"] },
    "body.arms": { "contains": ["body.arms.left", "body.arms.right"] },
    "body.arms.left": { "exclusive": true },
    "body.arms.right": { "exclusive": true },
    "body.legs": { "exclusive": true },
    "body.head": { "exclusive": true },
    "voice": { "exclusive": true, "parallel_with": ["body.arms", "body.head"] }
  },
  "actions": [
    {
      "name": "wave",
      "resources": ["body.arms.right"],
      "idempotent": false,
      "interruptible": true,
      "typical_duration_ms": 2600,
      "params": { "amplitude": [0, 1.2], "speed": [0.3, 2.0] }
    }
  ],
  "fallback_map": {}
}
```

### 3.4 低频语义状态快照（`StateSnapshot`）

```json
{
  "state_version": 109,
  "updated_at_ms": 1766150000120,
  "bodies": {
    "vrm_main": {
      "online": true,
      "mode": "chat",
      "expression": "happy",
      "active_locks": [
        { "resource": "body.arms.right", "cmd_id": "cmd_20261219_000181", "remaining_ms": 1400 }
      ]
    },
    "lamp_living": {
      "online": true,
      "power": "on",
      "brightness": 0.8
    }
  },
  "recent_receipts": [
    { "cmd_id": "cmd_20261219_000184", "status": "busy", "target_body": "vrm_main" }
  ]
}
```

---

## 4. 关键运行机制

### 4.1 大小脑双通路与“防失忆”时序

```mermaid
sequenceDiagram
    participant U as 用户
    participant R as 路由与仲裁 (神经中枢)
    participant N as Needle 3 (反射弧)
    participant B as 大脑 (本地/云端 LLM)
    participant S as 状态层 (本体感觉)
    participant E as 身体 (VRM / 灯 / 小车)

    U->>R: "举右手" (短口语 / 高确定性)
    R->>N: 快路径映射
    N-->>R: CommandEnvelope (epoch=42, confidence=0.96)
    R->>S: 检查 state_version & 资源锁
    R->>E: 放行指令 (获得 body.arms.right 租约)
    E-->>R: Receipt (accepted)
    R->>S: 回写事件日志 (state_version=110)

    Note over U,B: 若为复杂句 ("刚才那个别做了，改开客厅灯") 或置信度低于阈值
    U->>R: 复杂口语 / 闲聊
    R->>S: 读取最新 StateSnapshot (v110)
    R->>B: 用户文本 + 快照 (已知刚才举了右手)
    B-->>R: CommandEnvelope (epoch=43, priority=user_interrupt)
    R->>E: 抢占旧动作 & 执行开灯
    E-->>R: Receipt (preempted / already_on)
    R->>B: receipt 事件 (retry_allowed=false)
    B-->>U: 自然接话 ("好，先放下手啦，客厅灯早开着呢")
```

路由分级规则：
- **命中反射弧（Needle 3）**：必须同时满足“无否定词 / 无跨句指代 / 单一明确目标 / 置信度 ≥ 阈值”。
- **升级大脑**：出现否定、条件、多步骤、指代、闲聊、或反射弧置信度不足。
- **强制回写**：无论指令来自反射弧还是大脑，执行结果与状态变化都写入同一个 `StateSnapshot` 与 `EventLog`，确保下一轮大脑永远不会“失忆”。

### 4.2 层级资源锁与 Lease 防死锁

- **层级互斥**：申请 `body.whole` 锁时，仲裁层自动检查并锁定其子节点（`body.arms`、`body.legs`、`body.head`）；反之，子节点被占时 `body.whole` 也视为冲突。
- **跨资源并行**：`voice` 与 `body.arms` 可同时持有，支持“边挥手边说话”。
- **租约自动释放（Lease + Watchdog）**：每把锁在授予时绑定 `lease_ms = max(ttl_ms, expected_duration_ms) + grace_ms`；蓝牙断连、心跳超时或边缘端重启后自动回收锁，杜绝永久 `busy`。
- **抢占规则**：
  - `new.priority > holder.priority` → 抢占并向旧指令发 `preempted`；
  - `new.priority == holder.priority` 且未显式声明打断 → 拒绝并向新指令发 `busy`（附带 `remaining_ms`）；
  - `emergency` → 无条件立即抢占并递增 `epoch`。

### 4.3 传输层抽象（本地 / HTTP-WS / 蓝牙 BLE）

同一套信封与仲裁逻辑屏蔽底层差异，由各身体的 `TransportAdapter` 实现：
- **本地内存 / HTTP / WebSocket**（VRM 虚拟人、本地网关）：低延迟，直接传 JSON。
- **蓝牙 BLE**（ESP32 / 桌面机器人 / 外设）：
  - 注意单包 MTU 限制，使用紧凑键名或分包重装；
  - 依赖 `cmd_id` 去重应对重传；
  - 心跳间隔与断连回调直接接入 LockManager 的 Lease 回收。

---

## 5. 与现有 MyFriend（v0.1）代码的演进映射

| 模块 / 概念 | 现有文件 | 演进方式 |
| :--- | :--- | :--- |
| 协议信封与常量 | [src/assets/schema.mjs](../src/assets/schema.mjs) | 保留 20Hz / 53 骨 / 13 情绪定义；新增 `CommandEnvelope`、`ReceiptEnvelope`、`CapabilityManifest` 校验 schema |
| 反射弧（快路径） | [src/semantic/llm_client.mjs](../src/semantic/llm_client.mjs) | 保留 Slot 0/1 双槽隔离；在网关前抽象可插拔 `ReflexAdapter`（未来接入 Needle 3） |
| 意图编码器 | [src/decision/intent_encoder.mjs](../src/decision/intent_encoder.mjs) | 保留 24 维确定性拼装；后续按 [plane.md](./plane.md) 演进 `texts.bin` 与轻量投影层 |
| 神经中枢（仲裁与锁） | [src/gateway/queue.mjs](../src/gateway/queue.mjs)、[src/gateway/firewall.mjs](../src/gateway/firewall.mjs)、[src/gateway/server.mjs](../src/gateway/server.mjs) | 将单一 `epoch` 队列升级为 **层级资源锁表 + Lease Watchdog + `cmd_id` 幂等缓存 + 回执总线**；防火墙保留白名单与物理限位 |
| 本体感觉（状态层） | [src/presentation/telemetry.mjs](../src/presentation/telemetry.mjs) | 拆分高频 `TelemetryWindow`（仅 UI 看板用）与低频语义 `StateStore`（带 `state_version` 与 CAS，双向同步给大脑） |
| 多种身体 | [src/presentation/vrm_adapter.mjs](../src/presentation/vrm_adapter.mjs) | 将 VRM 封装为第一个实现 `BodyAdapter` + `CapabilityManifest` 的身体；新增一个模拟 `VirtualLampBody` 用于无硬件联调 |

---

## 6. 推荐分阶段落地顺序

1. **阶段 A（单机协议闭环，✅ 已落地）**：已在 [src/protocol/](../src/protocol/) 新增 `envelopes` / `lock_manager` / `state_store` / `body_adapter` / `hub`，接入 `vrm_main` 和模拟 `lamp_living`（虚拟灯），并在 [src/test_smoke.mjs](../src/test_smoke.mjs) 通过 `accepted`、`busy`、`preempted`、`already_on`、`unsupported`、`stale_state`、`cmd_id` 去重与租约超时自动回收校验。
2. **阶段 B（接真大脑与反射弧）**：接入本地 `Qwen3.5-0.8B`（`llama-server --parallel 2`）与可插拔云端模型接口；抽象 `Needle 3` 反射弧适配器与置信度升级路由，验证快慢双通路防失忆。
3. **阶段 C（真实动作资产与物理 FK，✅ 已落地）**：已接入 `assets/motion/` 的 `20Hz / 53 骨` `.bin` 轨迹库、决策模型训练权重、显式 `assetMode` / `weightsMode` fallback，以及基于静息骨长的双脚 FK 支撑检测。
4. **阶段 D（接入真实外设 / BLE）**：基于同一 `BodyAdapter` + `CapabilityManifest` 接入真实智能灯或桌面机器人/小车，压测断连重连、弱网重传与急停抢占。

---

## 7. 相关文档

- 现行 v0.1 代码架构与数学管线：[docs/ARCHITECTURE.md](./ARCHITECTURE.md)
- 开发与训练落地计划：[docs/plane.md](./plane.md)
- 项目简介与快速开始：[README.md](../README.md)
