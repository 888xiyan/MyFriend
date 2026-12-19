/**
 * 多种身体适配层：CapabilityManifest 描述规范、VRMBodyAdapter 与 VirtualLampBody（单机验证用模拟外设）。
 */

export function validateCapabilityManifest(manifest) {
  if (!manifest || typeof manifest !== 'object') {
    throw new Error('CapabilityManifest must be an object');
  }
  if (!manifest.body_id || typeof manifest.body_id !== 'string') {
    throw new Error('CapabilityManifest requires body_id');
  }
  if (!Array.isArray(manifest.actions)) {
    throw new Error('CapabilityManifest requires actions array');
  }
  return true;
}

/** 根据语义 side 推断 VRM 默认资源锁 */
export function resolveVRMResources(side = 'right') {
  if (side === 'left') return ['body.arms.left'];
  if (side === 'right') return ['body.arms.right'];
  if (side === 'center') return ['body.whole'];
  return ['body.arms.right'];
}

/** 身体 A：封装现有 20Hz MotionController 的 VRM 虚拟人适配器 */
export class VRMBodyAdapter {
  constructor(motionController, { bodyId = 'vrm_main' } = {}) {
    this.motionController = motionController;
    this.manifest = {
      body_id: bodyId,
      body_type: 'vrm_avatar',
      transport: 'local_memory',
      resources: {
        'body.whole': { contains: ['body.arms', 'body.legs', 'body.head'] },
        'body.arms': { contains: ['body.arms.left', 'body.arms.right'] },
        'body.arms.left': { exclusive: true },
        'body.arms.right': { exclusive: true },
        'body.legs': { exclusive: true },
        'body.head': { exclusive: true },
        voice: { exclusive: true, parallel_with: ['body.arms', 'body.arms.left', 'body.arms.right', 'body.head'] },
      },
      actions: [
        { name: '向上举过头部', aliases: ['raise', 'head_level'], resources: ['body.arms.right'], idempotent: false, interruptible: true, typical_duration_ms: 2000 },
        { name: '挥手', aliases: ['wave'], resources: ['body.arms.right'], idempotent: false, interruptible: true, typical_duration_ms: 2000 },
        { name: 'release', aliases: ['stop', 'idle'], resources: ['body.whole'], idempotent: true, interruptible: true, typical_duration_ms: 200 },
      ],
      fallback_map: {},
    };
  }

  supportsAction(actionName) {
    return this.manifest.actions.some(
      (a) => a.name === actionName || (Array.isArray(a.aliases) && a.aliases.includes(actionName)),
    );
  }

  getSemanticState() {
    return {
      online: true,
      mode: this.motionController.isResting ? 'idle' : this.motionController.isSpeaking ? 'speaking' : 'chat',
      expression: this.motionController.currentExpression,
      active_action: this.motionController.activeLocal?.clipId ?? null,
    };
  }

  execute(envelope) {
    const op = envelope.operation;
    if (op === 'release') {
      this.motionController.releaseAction();
      this.motionController.isSpeaking = false;
      this.motionController.setExpression('neutral');
      return { status: 'accepted', reason: 'released active action', statePatch: this.getSemanticState() };
    }

    const actionKey =
      envelope.payload?.actionKey ??
      (envelope.payload?.side && envelope.payload?.action
        ? `${envelope.payload.side}-${envelope.payload.action}`
        : null);

    if (!actionKey) {
      return { status: 'unsupported', reason: 'missing actionKey in VRM payload' };
    }

    const ok = this.motionController.triggerAction({
      actionKey,
      intent: envelope.payload,
    });
    if (!ok) {
      return { status: 'unsupported', reason: `action not found in trajectory store: ${actionKey}` };
    }
    return {
      status: 'accepted',
      reason: `executing ${actionKey}`,
      statePatch: this.getSemanticState(),
    };
  }
}

/** 身体 B：单机联调用虚拟智能灯（验证幂等 already_on / already_off 与跨身体路由） */
export class VirtualLampBody {
  constructor({ bodyId = 'lamp_living', initialPower = 'off' } = {}) {
    this.power = initialPower; // 'on' | 'off'
    this.brightness = initialPower === 'on' ? 0.8 : 0.0;
    this.manifest = {
      body_id: bodyId,
      body_type: 'smart_lamp',
      transport: 'virtual_local',
      resources: {
        'device.power': { exclusive: true },
      },
      actions: [
        { name: 'turn_on', aliases: ['on', '开灯'], resources: ['device.power'], idempotent: true, interruptible: true, typical_duration_ms: 100 },
        { name: 'turn_off', aliases: ['off', '关灯'], resources: ['device.power'], idempotent: true, interruptible: true, typical_duration_ms: 100 },
      ],
      fallback_map: {},
    };
  }

  supportsAction(actionName) {
    return this.manifest.actions.some(
      (a) => a.name === actionName || (Array.isArray(a.aliases) && a.aliases.includes(actionName)),
    );
  }

  getSemanticState() {
    return {
      online: true,
      power: this.power,
      brightness: this.brightness,
    };
  }

  execute(envelope) {
    const action = envelope.payload?.action;
    if (action === 'turn_on' || action === 'on' || action === '开灯') {
      if (this.power === 'on') {
        return { status: 'already_on', reason: 'lamp is already on', statePatch: this.getSemanticState() };
      }
      this.power = 'on';
      this.brightness = Number.isFinite(envelope.payload?.brightness) ? Math.max(0, Math.min(1, envelope.payload.brightness)) : 0.8;
      return { status: 'accepted', reason: 'lamp turned on', statePatch: this.getSemanticState() };
    }
    if (action === 'turn_off' || action === 'off' || action === '关灯') {
      if (this.power === 'off') {
        return { status: 'already_off', reason: 'lamp is already off', statePatch: this.getSemanticState() };
      }
      this.power = 'off';
      this.brightness = 0.0;
      return { status: 'accepted', reason: 'lamp turned off', statePatch: this.getSemanticState() };
    }
    return { status: 'unsupported', reason: `lamp does not support action: ${action}` };
  }
}
