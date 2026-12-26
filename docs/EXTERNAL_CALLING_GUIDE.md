# 外部程序调用说明

本文档说明外部程序如何调用 `MyFriend` 网关（默认 `http://127.0.0.1:8769`），涵盖 **演员/资源发现**、**独立 Worker 进程移交**、**剧场多步闭环（`sparse_frames`）** 以及 **对话与 TTS 接口**。

---

## 1. 核心原则

- **状态所有权**：外部程序（或剧场）保存世界与 VRM 状态；`MyFriend` 负责推理与局部增量补丁。
- **提示词隔离**：外部调用独立子进程（`external_worker`）时，主进程**严禁注入任何项目内部系统/人设/few-shot 提示词**，外部程序自主负责提示词。
- **坐标系全局硬约束**：右手坐标系、`Y-up`、米制（`1 unit = 1m`）、弧度制、四元数格式 `[qx, qy, qz, qw]`。

---

## 2. 发现演员与资源池

### 2.1 列出所有演员（不占用并发名额）
```bash
curl http://127.0.0.1:8769/api/actors
```

### 2.2 查看公共资源池与 SGLang 健康状态
```bash
curl http://127.0.0.1:8769/api/pools
curl http://127.0.0.1:8769/api/pools/health
```

### 2.3 路由 Dry-run 诊断（`explain`）
```bash
curl -X POST http://127.0.0.1:8769/api/route/explain \
  -H 'Content-Type: application/json' \
  -d '{"operation":"chat"}'
```

---

## 3. 独立子进程移交（`external_worker` 生命周期）

适用于外部程序需要独占一个演员进程并自行通信/销毁的场景。

### 3.1 申请并拉起独立 Worker
```bash
curl -X POST http://127.0.0.1:8769/api/jobs \
  -H 'Content-Type: application/json' \
  -d '{
    "actor_key": "default@1.0.0",
    "owner_type": "external_worker",
    "pool": "encoder",
    "auto_destroy_ms": 60000
  }'
```

返回示例（保存 `job_id`、`worker_endpoint` 和 `session_token`）：
```json
{
  "ok": true,
  "job": {
    "job_id": "job_1798300000000_0001",
    "actor_key": "default@1.0.0",
    "owner_type": "external_worker",
    "state": "working",
    "worker_pid": 12345,
    "worker_endpoint": "http://127.0.0.1:41234",
    "session_token": "a1b2c3d4...",
    "auto_destroy_ms": 60000
  }
}
```

### 3.2 直接与独立 Worker 通信（校验 `x-session-token`）
```bash
# 存活探针（无需 token）
curl http://127.0.0.1:41234/health

# 心跳保活（重置 idle 自毁计时器）
curl -X POST http://127.0.0.1:41234/ping \
  -H 'x-session-token: a1b2c3d4...'

# 派发步骤
curl -X POST http://127.0.0.1:41234/step \
  -H 'Content-Type: application/json' \
  -H 'x-session-token: a1b2c3d4...' \
  -d '{"seq":1}'
```

### 3.3 销毁 Worker 并回收并发名额
```bash
# 推荐：通知主进程回收工位与池名额
curl -X DELETE http://127.0.0.1:8769/api/jobs/job_1798300000000_0001

# 或直接销毁 Worker
curl -X DELETE http://127.0.0.1:41234/destroy \
  -H 'x-session-token: a1b2c3d4...'
```

**三重防泄漏兜底**：
1. 外部程序主动销毁（`DELETE /api/jobs/:id` 或 `DELETE /destroy`）
2. 主进程定期 `/health` 探活，失联即清理进程与槽位
3. Worker 内部 `auto_destroy_ms` 空闲超时自动销毁（`exit_reason: "auto_destroy_timeout"`）

---

## 4. 剧场多步闭环协议（P0 / P1 / P2）

### 4.1 初始化握手与下载 VRM
```bash
curl http://127.0.0.1:8769/api/actor
curl -o actor.vrm http://127.0.0.1:8769/api/actor/model.vrm
# 或按具体演员版本拉取：
curl -o actor.vrm http://127.0.0.1:8769/api/actors/default/1.0.0/model.vrm
```

### 4.2 发起回合（HTTP 模式或 SSE 流模式）
```bash
# 一次性返回 steps[] + turn_end
curl -X POST http://127.0.0.1:8769/api/stage/turn_start \
  -H 'Content-Type: application/json' \
  -d '{
    "turn_id": "turn_001",
    "epoch": 1,
    "prompt": "把桌上的水杯拿起来",
    "planner": "llm",
    "scene": {
      "scene_version": 14,
      "summary_text": "cup_main on desk_main [graspable, held=false]",
      "surfaces": [{ "id": "desk_main", "top_y": 0.75 }],
      "props": [
        {
          "id": "cup_main",
          "label": "水杯",
          "state": { "held": false },
          "affordances": ["grasp", "put_down"],
          "sockets": {
            "approach": [-0.22, 1.05, -0.35],
            "grasp": { "pos": [-0.22, 1.00, -0.28], "grip_preset": "cylinder_medium" }
          }
        }
      ]
    },
    "actor_state": {
      "anchor_pos": [0, 0, 0],
      "hand_occupancy": { "left": null, "right": null }
    }
  }'

# 或 SSE 实时流（断开连接自动 cancel）
curl -N -X POST http://127.0.0.1:8769/api/stage/stream \
  -H 'Content-Type: application/json' \
  -d '{"turn_id":"turn_002","epoch":2,"prompt":"你好","planner":"llm"}'
```

### 4.3 回执与打断
```bash
# step_ack（按 turn_id + epoch + seq 幂等去重；stale_state / preempted 不会自动重试）
curl -X POST http://127.0.0.1:8769/api/stage/step_ack \
  -H 'Content-Type: application/json' \
  -d '{"turn_id":"turn_001","epoch":1,"seq":1,"status":"applied"}'

# cancel（递增 epoch，中止在途推理与 TTS）
curl -X POST http://127.0.0.1:8769/api/stage/cancel \
  -H 'Content-Type: application/json' \
  -d '{"turn_id":"turn_001","epoch":3,"reason":"user_interrupt"}'
```

### 4.4 拉取缓存音频
`step.patch.speech.tts.audio_url` 形如 `/api/tts/seg_1_xxxx.mp3`，可直接 `GET`：
```bash
curl -o seg.mp3 http://127.0.0.1:8769/api/tts/seg_1_xxxx.mp3
```

---

## 5. 直接对话（SGLang）与 TTS 接口

### 5.1 对话 + 表情 + 动作（`sparse_frames`）
```bash
curl -X POST http://127.0.0.1:8769/api/message \
  -H 'Content-Type: application/json' \
  -d '{
    "text": "请用右手挥挥手打个招呼！",
    "planner": "sglang",
    "actor_key": "default@1.0.0"
  }'
```

当 `default@1.0.0` 开启了 `profile.allow_control: true` 时，返回示例：
```json
{
  "ok": true,
  "expression": "happy",
  "action": "wave_right",
  "reply": "你好呀！很高兴见到你！",
  "latencyMs": 242,
  "motion": {
    "mode": "sparse_frames",
    "sample_rate_hz": 20,
    "bone_mask": ["rightShoulder", "rightUpperArm", "rightLowerArm", "rightHand"],
    "frames": [{ "t_ms": 0, "rotations": { "rightUpperArm": [0, 0, 0, 1] } }]
  }
}
```

### 5.2 TTS 合成（自动忽略 Emoji 与 `[exp:]/[act:]/[g:]` 标签）
```bash
curl -X POST http://127.0.0.1:8769/api/tts \
  -H 'Content-Type: application/json' \
  -d '{"text":"当然能听见呢！😊","voice":"zh-CN-XiaoxiaoNeural"}'
```

返回 `{ ok, mimeType, audioBase64, boundaries }`（网络异常或未安装 `edge-tts` 时自动返回 `fallback: true` 及虚拟字幕时间轴 `boundaries`）。
