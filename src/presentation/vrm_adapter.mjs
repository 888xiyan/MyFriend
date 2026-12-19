/**
 * 第 1 层：交互与呈现层 — @pixiv/three-vrm 姿态与表情写入适配器。
 *
 * 这层是纯粹的“哑终端”：不参与任何意图解析或运动学求解，
 * 只负责把算好的 53 骨四元数、根位移与 13 种情绪权重写入 VRM 实例。
 */

import { BONE_NAMES_53 } from '../assets/schema.mjs';

/**
 * 将单帧控制输出写入 @pixiv/three-vrm 对象。
 * @param {object} vrm - Three.js 加载的 VRM 实例（含 humanoid 与 expressionManager）
 * @param {object} frameOutput - MotionController.step() 的返回值
 */
export function applyFrameToVRM(vrm, frameOutput) {
  if (!vrm || !frameOutput?.pose) return;

  const { pose, expressionWeights } = frameOutput;
  const humanoid = vrm.humanoid;

  if (humanoid?.getNormalizedBoneNode) {
    // 写入根位移（hips）
    const hips = humanoid.getNormalizedBoneNode('hips');
    if (hips?.position && pose.rootPos) {
      hips.position.set(pose.rootPos[0], pose.rootPos[1], pose.rootPos[2]);
    }
    // 写入 53 根骨骼的四元数
    for (let i = 0; i < BONE_NAMES_53.length; i++) {
      const boneName = BONE_NAMES_53[i];
      const q = pose.rotations[i];
      if (!q) continue;
      const node = humanoid.getNormalizedBoneNode(boneName);
      if (node?.quaternion) {
        node.quaternion.set(q[0], q[1], q[2], q[3]);
      }
    }
  }

  // 写入面部表情权重
  const exprMgr = vrm.expressionManager;
  if (exprMgr?.setValue && expressionWeights) {
    const knownChannels = ['neutral', 'happy', 'angry', 'sad', 'relaxed', 'surprised', 'blink'];
    for (const ch of knownChannels) {
      exprMgr.setValue(ch, expressionWeights[ch] ?? 0);
    }
    exprMgr.update?.();
  }
}
