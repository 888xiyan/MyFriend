# VRM 表现力与动作演进计划（plane）

本文档整合 **Edge TTS 语音链路** 与 **嘴型 → 丰富表情 → 复杂动作** 三阶段演进路线。整体遵循 **“先低成本快速见效，再逐层叠加投入”** 的原则，确保每一步都与现有 `src_vrm` 解耦架构兼容，显存优先留给 `Qwen3.5-0.8B`（反射弧）与 `Qwen3.5-4B on SGLang`（慢思考）。

---

## 0. 总体顺序与核心原则

| 阶段 | 目标 | 性价比 / 投入 | 显存开销 |
| :--- | :--- | :--- | :--- |
| **阶段一** | **嘴型与 TTS**（Edge TTS + 字幕边界 + `AnalyserNode` 实时口型） | 性价比最高，最快见效 | **0**（云端 Edge TTS） |
| **阶段二** | **丰富表情**（VA 二维坐标 + 自然眨眼 + 眼球微动 + 指数平滑 + 4B 流式标签衔接） | 改动小，观感提升大 | **0**（纯前端/呈现层数学） |
| **阶段三** | **复杂动作**（补充真实 `.vrma` / 动捕转换的 `.bin` 轨迹，重训决策层 MLP） | 投入最大 | 训练离线进行，推理仍为百级~万级参数 |

**三条不变的工程原则：**
1. **单一主时钟**：以浏览器 `AudioContext.currentTime` 为唯一时间源，字幕、口型、表情切换均挂载在同一时间轴上。
2. **适配器解耦**：TTS 抽象为统一契约（输出音频 + 可选 `boundaries`），以后从 Edge TTS 切换到 CosyVoice / GPT-SoVITS / Fish Speech 时，字幕、口型与表情代码无需改动。
3. **零核心依赖污染**：保持 [package.json](../../package.json) 纯 Node ESM 零依赖；Edge TTS 以独立轻量子进程 / 本地 HTTP 适配层接入。

---

## 1. 架构与数据流

```mermaid
flowchart LR
    U["用户输入"] --> R["Qwen3.5-0.8B 反射弧<br/>(动作意图 + 即时表情)"]
    U --> S["Qwen3.5-4B on SGLang<br/>(流式文本 + 内联标签)"]
    R --> HUB["NeuralHub / Gateway<br/>(epoch 仲裁 + voice 锁)"]
    S --> PAR["流式切句解析器<br/>[exp:xx][g:xx]text"]
    PAR --> SEG["SpeechSegment 队列<br/>(turn_id / epoch / seg_id)"]
    SEG --> TTS["Edge TTS 适配器<br/>(MP3 + 词/句边界)"]
    TTS --> CLK["前端播放器 (唯一主时钟)<br/>AudioContext.currentTime"]
    CLK --> SUB["字幕渲染 (boundaries)"]
    CLK --> LIP["实时口型模块<br/>(AnalyserNode 能量/频谱)"]
    CLK --> MIX["轻量表情混合器<br/>(VA + 眨眼 + 眼球微动 + 平滑)"]
    LIP --> VRM["presentation/vrm_adapter.mjs<br/>(情绪 + 口型防穿模混合)"]
    MIX --> VRM
    MC["motion/controller.mjs (20Hz)<br/>(资产轨迹 + 约束求解)"] --> VRM
```

### 1.1 最小调度单元：`SpeechSegment`
```js
{
  turn_id: "turn_001",
  epoch: 12,                 // 复用 protocol/envelopes.mjs 的 epoch，用于打断丢弃
  seg_id: 0,
  text: "没关系，我们慢慢来。",
  expression: "gentle",      // 沿用 assets/schema.mjs 的 EXPRESSION_ENUM
  gesture: "right_wave",     // none | left_wave | right_wave
  audioUrl: "/api/tts/...",  // MP3 / WAV / PCM
  boundaries: [              // Edge TTS 边界事件（毫秒），缺失时为 null
    { text: "没关系", offsetMs: 120, durationMs: 420 },
    { text: "我们慢慢来", offsetMs: 560, durationMs: 680 }
  ]
}
```

### 1.2 统一 TTS 适配器契约
```js
synthesize({ text, voice, rate, pitch, expression, signal })
  // -> Promise<{ audioBuffer: Uint8Array, mimeType: string, boundaries: Array | null }>
```

---

## 2. 阶段一：嘴型与 TTS（优先落地）

**目标**：零显存打通「文本 → Edge TTS → 音频播放 → 字幕边界同步 → 实时五元音口型」，独立于身体 `.bin` 轨迹。

### 2.1 `vrm_adapter.mjs` 补齐口型通道
- 改动文件：[presentation/vrm_adapter.mjs](../presentation/vrm_adapter.mjs)
- 现有仅写入：`['neutral', 'happy', 'angry', 'sad', 'relaxed', 'surprised', 'blink']`。
- 新增 VRM 标准口型通道：`['aa', 'ih', 'ou', 'ee', 'oh']`。
- 新增可选输入 `lipWeights`（默认全 `0`，保持对旧 `applyFrameToVRM(vrm, frameOutput)` 完全向后兼容）。
- 五元音口型总权重钳制在 `<= 1.0`。

### 2.2 接入 Edge TTS 适配器与网关接口
- 新增 `src_vrm/tts/edge_tts_adapter.mjs`：
  - 以独立轻量子进程（推荐 Python `edge-tts` worker，与现有 Needle worker 模式一致）调用 Edge TTS。
  - 必须支持 `AbortSignal` 取消和超时保护（如 `4s`），不泄漏子进程或 socket。
  - 失败时返回降级标记，前端自动切换为**纯字幕虚拟时钟模式**（按字数估算时长推进字幕，口型归零）。
- 改动文件：[gateway/server.mjs](../gateway/server.mjs)：
  - 新增 `POST /api/tts`，返回音频数据与 `boundaries` 边界事件。
  - 在 `GET /api/health` 增加 `tts: { provider: 'edge', ready }` 状态。

### 2.3 前端音频包络/频谱口型与字幕同步
- 改动范围：[实时交互演示.html](../../实时交互演示.html)（后续可抽离独立前端模块）。
- **Web Audio 管线**：`AudioBufferSourceNode` → `AnalyserNode`（`fftSize = 256`、`smoothingTimeConstant = 0.6`）→ `destination`。
- **实时口型驱动（独立于身体 `.bin`）**：
  - 每帧 `requestAnimationFrame` 读取时域 RMS 音量作为开口度基线；静音门限（如 `< 0.02`）快速归零闭嘴。
  - 将低/中/高频能量带映射为 `oh / aa / ee / ih / ou` 权重，做轻量 Attack/Release 平滑（张嘴快、闭嘴稍慢）。
- **字幕边界同步**：
  - 播放瞬间记录 `segStartTime = audioCtx.currentTime`。
  - 根据 `elapsedMs = (audioCtx.currentTime - segStartTime) * 1000` 与 `boundaries` 高亮当前词句。
  - 若以后切换到不带 `boundaries` 的本地 TTS（返回 `null`），自动退化为整句显示或按时长比例推进。
- **Autoplay 兼容**：用户首次点击交互/发送按钮时显式调用 `audioCtx.resume()`。

### 2.4 阶段一验收标准
- [ ] `POST /api/tts` 可正常返回 MP3 及中文词/句 `boundaries`，支持 `AbortSignal` 取消。
- [ ] `vrm_adapter.mjs` 支持 `aa / ih / ou / ee / oh` 写入，现有 `npm test` 与 `npm run test:smoke` 全部通过。
- [ ] 播放语音时嘴型随发音张合、随停顿准确闭合，字幕高亮与声音同步无明显漂移。

---

## 3. 阶段二：丰富表情（改动小）

**目标**：在呈现层增加一层轻量的 **表情混合器**，让角色在说话与待机时都有自然的微表情与眼神，并与口型防穿模混合。

### 3.1 轻量表情混合器（新增 `src_vrm/presentation/expression_mixer.mjs`）
1. **基于已有 VA 二维坐标驱动**：
   - 复用 [decision/intent_encoder.mjs](../decision/intent_encoder.mjs) 中已有的 `EXPRESSION_VA_MAP`（Valence-Arousal 二维连续坐标）与 `assets/schema.mjs` 的 13 种情绪枚举。
   - 支持连续情绪插值与强度调节（例如由 `arousal` 微调眨眼频率与眼皮开合，由 `valence` 调节笑意/舒缓基线）。
2. **自然眨眼定时器**：
   - 随机间隔（如 `2.5s ~ 5.5s`）触发一次快速闭合→回弹眨眼（`~150ms`），偶发双连眨。
   - 在 `sleepy` / `shy` 等情绪下按基线权重叠加，避免覆盖或死闭眼。
3. **眼球微动（Saccade / Gaze Drift）**：
   - 轻微的水平/垂直低幅视线漂移与微跳（不破坏与用户的眼神交流），待机时降低频度，说话时微微活跃。
4. **`0.2 ~ 0.4s` 指数平滑**：
   - 所有情绪通道切换均经一阶指数平滑（时间常数 `0.2~0.4s`），避免句间表情突跳。
   - 队列播完后保留 `300~500ms` 余韵，再平滑回落至 `neutral`。

### 3.2 表情与口型防穿模混合
- 在 [presentation/vrm_adapter.mjs](../presentation/vrm_adapter.mjs) 中分离 **基础情绪通道** 与 **口型通道**：
  - 当口型总能量 `sum(lipWeights) > 0.05` 时，对会牵动嘴部的情绪权重（如 `happy`、`surprised`）乘以抑制系数（约 `0.6 ~ 0.75`，可配置），防止与 `aa / oh` 叠加导致嘴部撕裂。

### 3.3 接入 0.8B 反射弧 + 4B on SGLang 流式标签与打断
- `4B on SGLang` 不等整段 JSON，改为按句输出轻量内联标签：
  ```text
  [exp:gentle][g:right_wave]没关系，我们慢慢来。[exp:happy]你今天想先聊什么？
  ```
- 首句到达前，由 `0.8B` 反射弧先下发过渡表情（如 `thinking`）。
- 复用 [protocol/envelopes.mjs](../protocol/envelopes.mjs) 的 `epoch` 与 [protocol/body_adapter.mjs](../protocol/body_adapter.mjs) 的 `voice` 资源锁：
  - 用户打断（`user_interrupt`）→ `epoch + 1` → 中止 SGLang 流与在途 TTS → 清空前端 `SpeechSegment` 队列 → 停止音频、口型归零、表情平滑回到新反射状态或 `neutral`。

### 3.4 阶段二验收标准
- [ ] 待机时能看到自然眨眼和轻微眼球微动，无机械定周期感。
- [ ] 连续两句不同情绪切换（如 `gentle` → `happy`）过渡平滑，无突变。
- [ ] `happy` + 大声说话（高 `aa` 权重）时嘴部自然不穿模。
- [ ] 说话中途打断能在 `100ms` 内停声、清字幕、归零口型，无旧句串音残留。

---

## 4. 阶段三：复杂动作（投入最大）

**目标**：**保持现有 MLP 与 20Hz 约束求解架构不变**，把主要精力投入高质量运动资产扩充与决策模型重训。

### 4.1 保持不变的底座架构
- 20Hz 主控管线：[motion/controller.mjs](../motion/controller.mjs)（接缝 Hermite 衰减、五次缓动局部轨道 `slerp`、4 轮求解 / 8 轮恢复 / 失败回退、临界阻尼平滑）。
- 决策层模型结构：微型 MLP / 岭回归 / AR(4)，不让 LLM 直接预测四元数或轨迹帧。
- 资产校验规范：`sampleRateHz === 20`、`boneCount === 53`、`skeletonHash` 一致性校验。

### 4.2 补充真实 `.vrma` / 动捕转换 `.bin` 资产
- 目标目录：`assets/motion/trajectories/`。
- 复用与完善现有转换脚本：[convert_assets.mjs](../convert_assets.mjs)（支持可选 HAST-SEC 重定向）与 [build_motion_assets.mjs](../build_motion_assets.mjs)。
- 扩展配套元数据：
  - 为每段新动作标注清晰的起止帧、骨骼掩码（`mask`）、动作类键、适用情绪/强度区间。
  - 在 [semantic/action_registry.mjs](../semantic/action_registry.mjs) 同步补充别名与白名单标准动作键。
  - 确保新资产通过 [eval/eval_motion_scenarios.mjs](../../eval/eval_motion_scenarios.mjs) 的物理指标验收（接地率、滑步、回退次数）。

### 4.3 重训决策层模型
- 基于扩充后的真实 `.bin` 轨迹数据集，使用 [train_phase2.mjs](../train_phase2.mjs) 重训：
  1. **`skill_selector`**（[decision/skill_selector.mjs](../decision/skill_selector.mjs)）：适配更多动作类与多变体片段 ID 选择，优化接缝顺滑度与重复周期预测。
  2. **`body_transition`**（[decision/body_transition.mjs](../decision/body_transition.mjs)）：学习更丰富底座原型间的自然转移概率。
     - **可选增强**：当动作原型库明显变大、出现短历史无法区分的重复循环或过渡模式时，将 `body_transition` 的历史长度从当前 `2` 扩展到 `4`（同步更新 `weight_io.mjs` 与权重校验规格）。

### 4.4 阶段三验收标准
- [ ] 新转换 `.bin` 资产全部通过 `skeletonHash`、`20Hz`、`53 骨` 硬校验。
- [ ] 运动评测报告中接地率保持高位、接缝无明显跳变、求解回退率低。
- [ ] 重训后的 `skill_selector` 与 `body_transition` 权重可被 `createAvatarEngine()` 正常加载（`weightsMode: "real"`），并通过 `npm run test:phase2` 与 `npm run test:smoke`。

---

## 5. 风险与降级预案

| 风险 | 影响 | 处理策略 |
| :--- | :--- | :--- |
| Edge TTS 网络超时 / 限流 | 无声、字幕卡住 | 4s 超时保护；失败自动退化为纯字幕虚拟时钟模式（按字数推进字幕与表情，口型关闭）。 |
| Edge TTS 中文边界粒度偏粗 | 难以做严格音素级口型 | 本阶段口型由前端 `AnalyserNode` 实时音频能量驱动，不依赖边界事件，彻底避免错位。 |
| 4B 偶发输出非法或缺失 `[exp:xx]` | 表情异常 | 用 `EXPRESSION_ENUM` 白名单过滤，非法/缺失时沿用上一句表情或回落 `neutral`。 |
| 新增动捕资产坐标系/骨长差异 | 穿地、滑步、反关节 | 转换阶段强制做骨架对齐与哈希校验；运行期由 20Hz 约束求解 + 硬验收兜底。 |

---

## 6. 里程碑检查清单

- [x] **阶段一（嘴型与 TTS）**
  - [x] `vrm_adapter.mjs` 补齐 `aa / ih / ou / ee / oh` 通道
  - [x] `edge_tts_adapter.mjs` 与网关 `POST /api/tts` 就绪（含 `boundaries` 与取消/超时）
  - [x] 前端 `AudioContext.currentTime` 主时钟 + `AnalyserNode` 实时口型 + 字幕高亮跑通
- [ ] **阶段二（丰富表情）**
  - [ ] 表情混合器上线（VA 二维坐标 + 自然眨眼 + 眼球微动 + `0.2~0.4s` 指数平滑）
  - [ ] 表情与口型防穿模抑制生效
  - [ ] `0.8B` 反射弧 + `4B on SGLang` 流式标签与 `epoch` 打断闭环
- [ ] **阶段三（复杂动作）**
  - [ ] `assets/motion/trajectories/` 扩充真实 `.vrma` / 动捕转换的 `.bin` 片段
  - [ ] 重训 `skill_selector` 与 `body_transition`（按需将历史长度扩到 4）
  - [ ] 通过运动物理评测、`test:phase2` 与 `test:smoke`
