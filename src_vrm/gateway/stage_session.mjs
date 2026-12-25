/**
 * 剧场 P1 多步闭环与局部热更新会话管理器（零第三方依赖）。
 *
 * 实现 docs/THEATER_MYFRIEND_PROTOCOL.md 的 5 类标准消息：
 * - 接收 turn_start -> 产出有序 step[]（稀疏骨骼帧 + face 增量 + speech/tts 增量 + scene 增量）
 * - 接收 step_ack   -> 校验 (turn_id, epoch, seq) 幂等；stale_state / preempted 不重试，直接结束
 * - 接收 cancel     -> 推进/校验 epoch，AbortSignal 中止在途请求，返回 turn_end(reason: "cancelled")
 * - 下发 turn_end   -> 保证每个回合有明确终态（completed | cancelled | stale_aborted | error）
 */

import { BONE_NAMES_53, FRAME_DT, SAMPLE_RATE_HZ } from '../assets/schema.mjs';
import {
  armAndFingerMaskForSide,
  buildFingerGripRotations,
  solveTwoBoneArmIK,
} from '../motion/arm_ik.mjs';
import { ExpressionMixer } from '../presentation/expression_mixer.mjs';
import { parseTaggedSegments } from '../semantic/segment_parser.mjs';
import { createVirtualTimelineBoundaries, estimateSpeechDurationMs } from '../tts/edge_tts_adapter.mjs';

export const SCHEMA_VERSION = '1.0';

const RIGHT_ARM_MASK = Object.freeze([
  'rightShoulder', 'rightUpperArm', 'rightLowerArm', 'rightHand',
]);
const LEFT_ARM_MASK = Object.freeze([
  'leftShoulder', 'leftUpperArm', 'leftLowerArm', 'leftHand',
]);

function boneMaskForSide(side) {
  if (side === 'left') return [...LEFT_ARM_MASK];
  if (side === 'right') return [...RIGHT_ARM_MASK];
  return [...LEFT_ARM_MASK, ...RIGHT_ARM_MASK];
}

function roundQuat(q) {
  return [
    Number(q[0].toFixed(4)),
    Number(q[1].toFixed(4)),
    Number(q[2].toFixed(4)),
    Number(q[3].toFixed(4)),
  ];
}

/** 将内部边界事件统一映射为协议约定的 snake_case */
export function normalizeBoundariesSnakeCase(boundaries) {
  if (!Array.isArray(boundaries)) return [];
  return boundaries.map((b) => ({
    type: String(b.type ?? 'WordBoundary'),
    text: String(b.text ?? ''),
    offset_ms: Number(b.offset_ms ?? b.offsetMs ?? 0),
    duration_ms: Number(b.duration_ms ?? b.durationMs ?? 0),
  }));
}

/** 根据 prompt / scene.props / actor_state 生成抓握或放下道具的 IK sparse_frames 与离散事件 */
export function buildPropInteractionStep({
  turnId,
  epoch,
  seq,
  prompt,
  scene,
  actorState,
}) {
  const props = Array.isArray(scene?.props) ? scene.props : [];
  if (props.length === 0) return null;

  const text = String(prompt ?? '');
  const wantGrasp = /拿|抓|端|捡|举起.*杯|pickup|grasp|pick up/i.test(text);
  const wantPutDown = /放下|放回|松开|put down|drop|release/i.test(text);
  if (!wantGrasp && !wantPutDown) return null;

  const expectedSceneVersion = scene?.scene_version ?? null;
  const surfaces = Array.isArray(scene?.surfaces) ? scene.surfaces : [];
  const minSurfaceY = surfaces.length > 0
    ? Math.max(...surfaces.map((s) => (Number.isFinite(s?.top_y) ? s.top_y : -Infinity)))
    : null;
  const surfaceFloor = Number.isFinite(minSurfaceY) && minSurfaceY > -Infinity ? minSurfaceY : null;

  const anchorPos = Array.isArray(actorState?.anchor_pos) ? actorState.anchor_pos : [0, 0, 0];
  const side = /左|left/i.test(text) ? 'left' : 'right';
  const shoulderWorldPos = [
    anchorPos[0] + (side === 'left' ? 0.164 : -0.164),
    anchorPos[1] + 1.30,
    anchorPos[2],
  ];

  // 放下手中已握持道具
  if (wantPutDown) {
    const heldId = actorState?.hand_occupancy?.[side] ?? actorState?.hand_occupancy?.right ?? actorState?.hand_occupancy?.left;
    if (!heldId) return null;
    const actualSide = actorState?.hand_occupancy?.right === heldId ? 'right' : (actorState?.hand_occupancy?.left === heldId ? 'left' : side);
    const mask = armAndFingerMaskForSide(actualSide);
    const openFingers = buildFingerGripRotations(actualSide, 'open');
    return {
      step: {
        schema_version: SCHEMA_VERSION,
        type: 'step',
        turn_id: turnId,
        epoch,
        seq,
        expected_scene_version: expectedSceneVersion,
        continue: true,
        patch: {
          motion: {
            mode: 'sparse_frames',
            sample_rate_hz: SAMPLE_RATE_HZ,
            bone_mask: mask,
            frames: [
              { t_ms: 0, rotations: { ...openFingers } },
              { t_ms: 250, rotations: { ...openFingers } },
            ],
          },
        },
        events: [
          {
            t_ms: 250,
            type: 'detach_prop',
            prop_id: heldId,
            hand: actualSide,
            expected_scene_version: expectedSceneVersion,
          },
        ],
        need_ack: true,
      },
      reachable: true,
      prop_id: heldId,
    };
  }

  // 抓握桌面上的可用道具
  const matched = props.find((p) =>
    p &&
    p.sockets?.grasp?.pos &&
    (!p.state?.held) &&
    ((p.label && text.includes(p.label)) || (p.id && text.includes(p.id))),
  ) ?? props.find((p) => p && p.sockets?.grasp?.pos && !p.state?.held && Array.isArray(p.affordances) && p.affordances.includes('grasp'));

  if (!matched) return null;

  const approachPos = Array.isArray(matched.sockets?.approach) ? matched.sockets.approach : matched.sockets.grasp.pos;
  const graspPos = matched.sockets.grasp.pos;
  const presetName = matched.sockets?.grasp?.grip_preset ?? 'cylinder_medium';

  const ikApproach = solveTwoBoneArmIK({ side, shoulderWorldPos, targetWorldPos: approachPos, minSurfaceY: surfaceFloor });
  const ikGrasp = solveTwoBoneArmIK({ side, shoulderWorldPos, targetWorldPos: graspPos, minSurfaceY: surfaceFloor });
  if (!ikGrasp.reachable) {
    return { reachable: false, prop_id: matched.id, step: null };
  }

  const upperName = side === 'left' ? 'leftUpperArm' : 'rightUpperArm';
  const lowerName = side === 'left' ? 'leftLowerArm' : 'rightLowerArm';
  const mask = armAndFingerMaskForSide(side);
  const openFingers = buildFingerGripRotations(side, 'open');
  const gripFingers = buildFingerGripRotations(side, presetName);

  return {
    reachable: true,
    prop_id: matched.id,
    step: {
      schema_version: SCHEMA_VERSION,
      type: 'step',
      turn_id: turnId,
      epoch,
      seq,
      expected_scene_version: expectedSceneVersion,
      continue: true,
      patch: {
        motion: {
          mode: 'sparse_frames',
          sample_rate_hz: SAMPLE_RATE_HZ,
          bone_mask: mask,
          frames: [
            {
              t_ms: 0,
              rotations: {
                [upperName]: roundQuat(ikApproach.upperArmQuat),
                [lowerName]: roundQuat(ikApproach.lowerArmQuat),
                ...openFingers,
              },
            },
            {
              t_ms: 450,
              rotations: {
                [upperName]: roundQuat(ikGrasp.upperArmQuat),
                [lowerName]: roundQuat(ikGrasp.lowerArmQuat),
                ...openFingers,
              },
            },
            {
              t_ms: 650,
              rotations: {
                [upperName]: roundQuat(ikGrasp.upperArmQuat),
                [lowerName]: roundQuat(ikGrasp.lowerArmQuat),
                ...gripFingers,
              },
            },
          ],
        },
      },
      events: [
        {
          t_ms: 650,
          type: 'attach_prop',
          prop_id: matched.id,
          hand: side,
          expected_scene_version: expectedSceneVersion,
        },
      ],
      need_ack: true,
    },
  };
}

/** 从 MotionController 采样一组仅含 bone_mask 骨骼的稀疏帧 */
export function sampleSparseMotionPatch(motionController, actionKey, boneMask, { frameCount = 12, includeRootPos = false } = {}) {
  const maskSet = new Set(boneMask);
  const frames = [];
  if (motionController?.triggerAction && actionKey) {
    motionController.triggerAction({ actionKey });
  }
  for (let i = 0; i < frameCount; i++) {
    const out = motionController.step(FRAME_DT);
    const rotations = {};
    for (let b = 0; b < BONE_NAMES_53.length; b++) {
      const name = BONE_NAMES_53[b];
      if (!maskSet.has(name)) continue;
      const q = out.pose?.rotations?.[b];
      if (q) rotations[name] = roundQuat(q);
    }
    const frame = { t_ms: Math.round(i * FRAME_DT * 1000), rotations };
    if (includeRootPos && out.pose?.rootPos) {
      frame.root_pos = out.pose.rootPos.map((v) => Number(v.toFixed(4)));
    }
    frames.push(frame);
  }
  return {
    mode: 'sparse_frames',
    sample_rate_hz: SAMPLE_RATE_HZ,
    bone_mask: [...boneMask],
    frames,
  };
}

export class StageSessionManager {
  constructor({ gateway, maxAudioCache = 32 } = {}) {
    this.gateway = gateway;
    this.maxAudioCache = maxAudioCache;
    this.turns = new Map(); // turn_id -> turn record
    this.ackedKeys = new Set(); // `${turn_id}:${epoch}:${seq}`
    this.audioCache = new Map(); // audioId -> { buffer: Buffer, mimeType: string }
    this.audioSeq = 0;
    this.latestEpoch = 0;
    this.expressionMixer = new ExpressionMixer({ smoothTauSec: 0.26, lingerMs: 400 });
  }

  #cacheAudio(audioBase64, mimeType = 'audio/mpeg') {
    if (!audioBase64) return null;
    this.audioSeq += 1;
    const id = `seg_${this.audioSeq}_${Date.now()}`;
    const buffer = Buffer.from(audioBase64, 'base64');
    this.audioCache.set(id, { buffer, mimeType });
    if (this.audioCache.size > this.maxAudioCache) {
      const oldestKey = this.audioCache.keys().next().value;
      if (oldestKey) this.audioCache.delete(oldestKey);
    }
    return `/api/tts/${id}.mp3`;
  }

  getCachedAudio(id) {
    return this.audioCache.get(id) ?? null;
  }

  buildTurnEnd({ turn_id, epoch, seq, reason = 'completed', final_hint = null }) {
    const out = {
      schema_version: SCHEMA_VERSION,
      type: 'turn_end',
      turn_id,
      epoch,
      seq,
      reason,
    };
    if (final_hint) out.final_hint = final_hint;
    return out;
  }

  /**
   * 处理 turn_start：调用现有 gateway.handleMessage，拆分为多步增量 step。
   * 支持可选 onStep(step) 回调供 SSE 实时推送。
   */
  async handleTurnStart(msg = {}, { onStep = null } = {}) {
    const turnId = String(msg.turn_id ?? `turn_${Date.now()}`);
    const epoch = Number.isFinite(msg.epoch) ? msg.epoch : this.latestEpoch + 1;
    const prompt = String(msg.prompt ?? msg.text ?? '').trim();
    const scene = msg.scene ?? null;
    const actorState = msg.actor_state ?? null;
    const expectedSceneVersion = scene?.scene_version ?? null;

    if (epoch < this.latestEpoch) {
      return {
        ok: true,
        turn_id: turnId,
        epoch,
        steps: [],
        end: this.buildTurnEnd({ turn_id: turnId, epoch, seq: 1, reason: 'cancelled' }),
      };
    }

    // 新回合到来，若旧回合仍在运行则标记取消
    for (const [oldId, rec] of this.turns.entries()) {
      if (!rec.ended && oldId !== turnId && rec.epoch < epoch) {
        rec.abortCtrl.abort();
        rec.ended = true;
      }
    }
    this.latestEpoch = Math.max(this.latestEpoch, epoch);

    const abortCtrl = new AbortController();
    const turn = {
      turn_id: turnId,
      epoch,
      expected_scene_version: expectedSceneVersion,
      abortCtrl,
      steps: [],
      nextIndex: 0,
      lastSeq: 0,
      ended: false,
      endReason: null,
    };
    this.turns.set(turnId, turn);

    // 用剧场上报的真实姿态衔接起手接缝
    if (actorState?.pose && this.gateway?.motionController?.seedFromExternalPose) {
      this.gateway.motionController.seedFromExternalPose(actorState.pose);
    }

    try {
      const plan = await this.gateway.handleMessage(prompt, {
        interrupt: Boolean(msg.interrupt),
        planner: msg.planner ?? null,
        connectLlm: msg.connectLlm,
        scene,
        actorState,
      });

      if (abortCtrl.signal.aborted || turn.ended) {
        const end = this.buildTurnEnd({
          turn_id: turnId,
          epoch,
          seq: turn.lastSeq + 1,
          reason: 'cancelled',
        });
        turn.ended = true;
        return { ok: true, turn_id: turnId, epoch, steps: [], end };
      }

      const steps = [];
      let seq = 0;

      // 0. 若涉及场景道具抓握/放下，优先使用解析式 Two-Bone IK + 15 指骨预设 + 离散事件
      const propAction = buildPropInteractionStep({
        turnId,
        epoch,
        seq: seq + 1,
        prompt,
        scene,
        actorState,
      });
      if (propAction?.step) {
        seq += 1;
        steps.push(propAction.step);
        if (onStep) await onStep(propAction.step);
      }

      // 1. 局部动作步（仅在有可执行动作时发 sparse_frames，绝不覆盖未列出的骨骼）
      const intents = Array.isArray(plan?.intents) ? plan.intents : [];
      if (!propAction?.step && intents.length > 0 && this.gateway?.motionController) {
        const first = intents[0];
        const mask = boneMaskForSide(first.side);
        const motionPatch = sampleSparseMotionPatch(
          this.gateway.motionController,
          first.actionKey,
          mask,
          { frameCount: 8, includeRootPos: false },
        );
        seq += 1;
        const step = {
          schema_version: SCHEMA_VERSION,
          type: 'step',
          turn_id: turnId,
          epoch,
          seq,
          expected_scene_version: expectedSceneVersion,
          continue: true,
          patch: { motion: motionPatch },
          events: [],
          need_ack: true,
        };
        steps.push(step);
        if (onStep) await onStep(step);
      }

      // 2. 语音/字幕/表情分句步（复用 StreamingSegmentParser + ExpressionMixer + EdgeTTSAdapter）
      const replyText = String(plan?.reply ?? '').trim();
      const baseExpr = plan?.expression ?? 'neutral';
      if (replyText) {
        const segs = parseTaggedSegments(replyText, {
          turnId,
          epoch,
          defaultExpression: baseExpr,
        });
        for (const seg of segs) {
          if (abortCtrl.signal.aborted || turn.ended) break;

          this.expressionMixer.setExpression(seg.expression);
          const mixed = this.expressionMixer.step(0.25, { isSpeaking: true });

          let ttsBlock;
          if (this.gateway?.ttsAdapter) {
            try {
              const ttsResp = await this.gateway.ttsAdapter.synthesize({
                text: seg.text,
                signal: abortCtrl.signal,
              });
              const audioUrl = this.#cacheAudio(ttsResp.audioBase64, ttsResp.mimeType);
              ttsBlock = {
                provider: ttsResp.provider ?? 'edge',
                fallback: false,
                format: 'mp3',
                audio_url: audioUrl,
                duration_ms: estimateSpeechDurationMs(seg.text),
                boundaries: normalizeBoundariesSnakeCase(ttsResp.boundaries),
              };
            } catch (err) {
              if (abortCtrl.signal.aborted) break;
              const est = estimateSpeechDurationMs(seg.text);
              ttsBlock = {
                provider: 'virtual',
                fallback: true,
                format: 'none',
                audio_url: null,
                duration_ms: est,
                boundaries: normalizeBoundariesSnakeCase(createVirtualTimelineBoundaries(seg.text, est)),
                error: err?.message ?? String(err),
              };
            }
          } else {
            const est = estimateSpeechDurationMs(seg.text);
            ttsBlock = {
              provider: 'virtual',
              fallback: true,
              format: 'none',
              audio_url: null,
              duration_ms: est,
              boundaries: normalizeBoundariesSnakeCase(createVirtualTimelineBoundaries(seg.text, est)),
            };
          }

          seq += 1;
          const step = {
            schema_version: SCHEMA_VERSION,
            type: 'step',
            turn_id: turnId,
            epoch,
            seq,
            expected_scene_version: expectedSceneVersion,
            continue: true,
            patch: {
              face: {
                expression: mixed.expression,
                expression_weights: mixed.weights,
                gaze: mixed.gaze,
              },
              speech: {
                seg_id: seg.seg_id,
                text: seg.text,
                tts: ttsBlock,
              },
            },
            events: [],
            need_ack: true,
          };
          steps.push(step);
          if (onStep) await onStep(step);
        }
      } else if (baseExpr) {
        // 没有回复文本时仅做局部表情增量更新
        this.expressionMixer.setExpression(baseExpr);
        const mixed = this.expressionMixer.step(0.25, { isSpeaking: false });
        seq += 1;
        const step = {
          schema_version: SCHEMA_VERSION,
          type: 'step',
          turn_id: turnId,
          epoch,
          seq,
          expected_scene_version: expectedSceneVersion,
          continue: true,
          patch: {
            face: {
              expression: mixed.expression,
              expression_weights: mixed.weights,
              gaze: mixed.gaze,
            },
          },
          events: [],
          need_ack: true,
        };
        steps.push(step);
        if (onStep) await onStep(step);
      }

      if (steps.length > 0) {
        steps[steps.length - 1].continue = false;
      }

      turn.steps = steps;
      turn.lastSeq = seq;
      const reason = abortCtrl.signal.aborted || turn.ended ? 'cancelled' : 'completed';
      turn.ended = true;
      const end = this.buildTurnEnd({ turn_id: turnId, epoch, seq: seq + 1, reason });
      return { ok: true, turn_id: turnId, epoch, steps, end };
    } catch (err) {
      turn.ended = true;
      const end = this.buildTurnEnd({
        turn_id: turnId,
        epoch,
        seq: turn.lastSeq + 1,
        reason: abortCtrl.signal.aborted ? 'cancelled' : 'error',
      });
      return { ok: false, error: err?.message ?? String(err), turn_id: turnId, epoch, steps: turn.steps, end };
    }
  }

  /**
   * 处理 step_ack：校验幂等与状态；stale_state / preempted 绝不自动重试。
   */
  handleStepAck(msg = {}) {
    const turnId = String(msg.turn_id ?? '');
    const epoch = Number(msg.epoch ?? 0);
    const seq = Number(msg.seq ?? 0);
    const status = String(msg.status ?? 'applied');
    const key = `${turnId}:${epoch}:${seq}`;

    if (this.ackedKeys.has(key)) {
      return { ok: true, deduplicated: true, ack_status: status, retry_allowed: false, end: null };
    }
    this.ackedKeys.add(key);

    const turn = this.turns.get(turnId);
    if (status === 'stale_state') {
      if (turn) {
        turn.abortCtrl.abort();
        turn.ended = true;
        turn.endReason = 'stale_aborted';
      }
      return {
        ok: true,
        deduplicated: false,
        ack_status: status,
        retry_allowed: false,
        end: this.buildTurnEnd({ turn_id: turnId, epoch, seq: seq + 1, reason: 'stale_aborted' }),
      };
    }

    if (status === 'preempted') {
      if (turn) {
        turn.abortCtrl.abort();
        turn.ended = true;
        turn.endReason = 'cancelled';
      }
      return {
        ok: true,
        deduplicated: false,
        ack_status: status,
        retry_allowed: false,
        end: this.buildTurnEnd({ turn_id: turnId, epoch, seq: seq + 1, reason: 'cancelled' }),
      };
    }

    return {
      ok: true,
      deduplicated: false,
      ack_status: status,
      retry_allowed: false,
      end: null,
    };
  }

  /** 处理 cancel：立即递增/更新 epoch，中止在途回合 */
  handleCancel(msg = {}) {
    const turnId = String(msg.turn_id ?? '');
    const epoch = Number.isFinite(msg.epoch) ? msg.epoch : this.latestEpoch + 1;
    this.latestEpoch = Math.max(this.latestEpoch, epoch);

    const turn = this.turns.get(turnId);
    let seq = 1;
    if (turn) {
      turn.abortCtrl.abort();
      turn.ended = true;
      turn.endReason = 'cancelled';
      seq = turn.lastSeq + 1;
    }

    return {
      ok: true,
      end: this.buildTurnEnd({ turn_id: turnId, epoch, seq, reason: 'cancelled' }),
    };
  }
}
