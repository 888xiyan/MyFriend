/**
 * 神经中枢协议契约：统一指令信封（CommandEnvelope）与回执信封（ReceiptEnvelope）。
 * 对应 docs/OVERALL_DESIGN.md 第 3 节。
 */

export const SCHEMA_VERSION = '1.0';

export const PRIORITY_LEVELS = Object.freeze([
  'background',
  'normal',
  'user_interrupt',
  'emergency',
]);

export const PRIORITY_RANK = Object.freeze({
  background: 0,
  normal: 1,
  user_interrupt: 2,
  emergency: 3,
});

export const RECEIPT_STATUS = Object.freeze([
  'accepted',
  'completed',
  'busy',
  'preempted',
  'already_on',
  'already_off',
  'stale_state',
  'unsupported',
  'timeout',
  'safety_blocked',
]);

let cmdSeq = 0;
let rcptSeq = 0;

export function nextCmdId(prefix = 'cmd') {
  cmdSeq += 1;
  return `${prefix}_${Date.now()}_${String(cmdSeq).padStart(6, '0')}`;
}

export function nextReceiptId() {
  rcptSeq += 1;
  return `rcpt_${Date.now()}_${String(rcptSeq).padStart(6, '0')}`;
}

/** 构造统一指令信封 */
export function createCommandEnvelope({
  cmd_id = nextCmdId(),
  epoch = 0,
  priority = 'normal',
  source = 'brain',
  target_body = 'vrm_main',
  resources = [],
  operation = 'command',
  expected_state_version = null,
  ttl_ms = 3000,
  idempotent = false,
  payload = {},
} = {}) {
  return {
    schema_version: SCHEMA_VERSION,
    cmd_id,
    epoch,
    priority: PRIORITY_RANK[priority] !== undefined ? priority : 'normal',
    source,
    target_body,
    resources: Array.isArray(resources) ? [...resources] : [],
    operation,
    expected_state_version,
    ttl_ms: Number.isFinite(ttl_ms) && ttl_ms > 0 ? Math.round(ttl_ms) : 3000,
    idempotent: Boolean(idempotent),
    payload: payload && typeof payload === 'object' ? { ...payload } : {},
  };
}

/** 校验指令信封基础结构 */
export function validateCommandEnvelope(env) {
  if (!env || typeof env !== 'object') {
    return { ok: false, reason: 'envelope must be an object' };
  }
  if (!env.cmd_id || typeof env.cmd_id !== 'string') {
    return { ok: false, reason: 'missing cmd_id' };
  }
  if (!env.target_body || typeof env.target_body !== 'string') {
    return { ok: false, reason: 'missing target_body' };
  }
  if (PRIORITY_RANK[env.priority] === undefined) {
    return { ok: false, reason: `invalid priority: ${env.priority}` };
  }
  if (!Array.isArray(env.resources)) {
    return { ok: false, reason: 'resources must be an array' };
  }
  return { ok: true, reason: null };
}

/**
 * 构造统一回执信封。
 * 默认 retry_allowed = false，防止大模型收到回执后自动重试形成死循环。
 */
export function createReceiptEnvelope({
  cmd_id,
  target_body,
  status,
  holder_cmd_id = null,
  locked_resources = [],
  remaining_ms = 0,
  state_version = 0,
  retry_allowed = false,
  reason = '',
}) {
  return {
    schema_version: SCHEMA_VERSION,
    receipt_id: nextReceiptId(),
    cmd_id,
    target_body,
    status,
    holder_cmd_id,
    locked_resources: Array.isArray(locked_resources) ? [...locked_resources] : [],
    remaining_ms: Math.max(0, Math.round(remaining_ms)),
    state_version,
    retry_allowed: Boolean(retry_allowed),
    reason: String(reason ?? ''),
  };
}
