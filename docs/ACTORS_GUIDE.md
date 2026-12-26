# `actors/` 演员包编写说明

MyFriend 采用**自包含演员包**结构：每个演员的每个版本独立存放在 `actors/<actor_id>/<version>/`，平台主程序只负责读取、Preflight 校验、调度与展示。

---

## 1. 目录结构

```text
actors/<actor_id>/<version>/
├── actor.json           # ★ 必填：入职合同（身份、资产路径、绑定、能力）
├── soul.md              # 可选：灵魂/人设设定
├── memory.md            # 可选：长期记忆
├── avatar.png           # 可选：头像（支持 png/jpg/svg）
├── avatar.vrm           # 可选：VRM 3D 模型（缺失时手办台使用程序化人偶）
├── ik/
│   └── profile.json     # 可选：演员专属臂长、防穿桌余量、最大跳跃高度与握持预设
├── parser/
│   └── aliases.json     # 可选：声明式动作白名单与中英文别名表
├── motion/              # 可选：20Hz / 53 骨 .bin 轨迹资产
│   ├── manifest.json
│   ├── codes.bin / codes.json
│   ├── idle.bin / idle.json
│   └── trajectories/*.bin
└── decision/            # 可选：MLP 决策权重（*.json）
```

> 参考示例：仓库自带的 [actors/default/1.0.0/](../actors/default/1.0.0/)。

---

## 2. 命名与安全规则

- `actor_id` 与 `version` 仅允许匹配 `^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$`（**必须以字母或数字开头**）。
- 所有 `actor.json` 中引用的相对路径必须在当前 `actors/<actor_id>/<version>/` 目录内，禁止 `../` 路径穿越。
- `security.allow_custom_code` 默认为 `false`：`intent_parser.mode` 设为 `"custom_code"` 会被 Preflight 判为 `invalid` 并拒绝接单。
- **禁止热覆盖在岗版本**：当某版本 `work_state === "working"` 时，不允许上传覆盖或重新扫描替换，需新建版本号（如 `1.0.0 → 1.0.1`）。

---

## 3. `actor.json` 字段说明

```json
{
  "schema_version": "1.0",
  "actor_id": "alice",
  "version": "1.0.0",
  "display_name": "Alice Companion",
  "skeleton_hash": "86a08bdbb765ec49",
  "sample_rate_hz": 20,
  "profile": {
    "gender": "女",
    "personality": "温柔、元气",
    "bio": "简短介绍这位演员的特点。",
    "allow_control": true
  },
  "assets": {
    "avatar": "avatar.png",
    "soul": "soul.md",
    "memory": "memory.md",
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
    "preferred_tags": ["local"],
    "bindings": {
      "slow": "qwen-2b-sglang"
    }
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

### 关键校验字段
| 字段 | 要求 |
| :--- | :--- |
| `actor_id` / `version` | 必填，组成唯一键 `<actor_id>@<version>` |
| `sample_rate_hz` | 必须为 `20`（否则 `invalid`） |
| `skeleton_hash` | 必须与平台 53 骨顺序哈希一致：`86a08bdbb765ec49`（否则 `invalid`） |
| `profile.allow_control` | 布尔值；设为 `true` 时，在详情页对话才会向模型注入 `[act:xx]` 动作工具提示词 |
| `defaults.bindings` | 可选，绑定 `fast` / `slow` / `tts` / `encoder` 资源池中的实例 ID |

---

## 4. `ik/profile.json`（可选）

不同身高、臂长与手指比例的演员只需替换此文件，无需修改代码：

```json
{
  "schema_version": "1.0",
  "actor_id": "alice",
  "version": "1.0.0",
  "coordinate_system": "right-handed-y-up-meters",
  "arm_lengths": {
    "upper": 0.248,
    "lower": 0.222
  },
  "surface_clearance_m": 0.025,
  "max_jump_height_m": 0.35,
  "grip_presets": {
    "open": { "thumb": 0.05, "index": 0.06, "middle": 0.08, "ring": 0.1, "little": 0.12 },
    "cylinder_medium": { "thumb": 0.55, "index": 0.85, "middle": 0.92, "ring": 0.95, "little": 1.0 },
    "pinch": { "thumb": 0.72, "index": 0.88, "middle": 0.25, "ring": 0.28, "little": 0.3 },
    "power": { "thumb": 0.65, "index": 0.95, "middle": 1.0, "ring": 1.05, "little": 1.05 },
    "ball": { "thumb": 0.45, "index": 0.6, "middle": 0.68, "ring": 0.7, "little": 0.72 }
  }
}
```

---

## 5. `parser/aliases.json`（声明式动作词表）

```json
{
  "schema_version": "1.0",
  "actions": [
    "left-向上举过头部",
    "right-向上举过头部",
    "left-挥手",
    "right-挥手"
  ],
  "aliases": {
    "举过头顶": "向上举过头部",
    "举手": "向上举过头部",
    "举高": "向上举过头部",
    "招手": "挥手",
    "打招呼": "挥手"
  }
}
```

---

## 6. Preflight 健康态

平台扫描 `actors/<actor_id>/<version>/` 后给出正交状态：

- **`health`（资产可用态）**
  - `valid`：全部契约与声明文件校验通过
  - `degraded`：契约与骨架合法，但缺失部分可选资产（如未放 `avatar.vrm` 或 `avatar.png`），仍可接单并显式降级预览
  - `invalid`：缺少 `actor.json`、JSON 损坏、骨架哈希/采样率不匹配、路径穿越或违规 `custom_code`，**禁止接单**
- **`work_state`（工位态）**：`idle` | `working` | `busy` | `cooldown`

---

## 7. 上传、复制新版本与导出

- **Web 控制台**：`http://127.0.0.1:8769/`
  - `#upload`：填写元数据、拖拽 `.vrm`、可选填 `ik/profile.json`，提交即执行 Preflight。
  - `#actor/<id>/<version>`：版本编号旁点击 **`+`** 自动复制并递增 patch 版本号（如 `1.0.0 → 1.0.1`）；点击 **`导出`** 自由勾选要打包进 `.zip` 的资产。
- **HTTP API**：
  - 上传：`POST /api/actors/upload`
  - 更新身份与头像：`PATCH /api/actors/:id/:version/profile`
  - 更新绑定资源：`PATCH /api/actors/:id/:version/bindings`
  - 读写灵魂/记忆与操控权限：`GET/PUT /api/actors/:id/:version/mind`
  - 复制新版本：`POST /api/actors/:id/:version/clone`
  - 获取导出清单 / 下载 ZIP：`GET /api/actors/:id/:version/export-manifest`、`POST /api/actors/:id/:version/export`
