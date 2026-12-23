/**
 * 把低频 StateSnapshot 压成短文本，供 Slot 0 / Slot 1 下一轮读取。
 * 只保留离散语义、灯状态和最近回执，不包含关节、四元数或轨迹帧。
 */

export function formatProprioception(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return '';
  const lines = [`state_version=${snapshot.state_version ?? '?'}`];
  const bodies = snapshot.bodies && typeof snapshot.bodies === 'object' ? snapshot.bodies : {};

  const vrm = bodies.vrm_main;
  if (vrm) {
    lines.push(
      `vrm mode=${vrm.mode ?? 'unknown'} expression=${vrm.expression ?? 'neutral'} action=${vrm.active_action ?? 'none'}`,
    );
  }

  const lamp = bodies.lamp_living;
  if (lamp && lamp.power) {
    lines.push(`lamp power=${lamp.power}`);
  }

  const receipts = Array.isArray(snapshot.recent_receipts) ? snapshot.recent_receipts.slice(-4) : [];
  for (const receipt of receipts) {
    const reason = receipt.reason ? ` ${receipt.reason}` : '';
    lines.push(`receipt ${receipt.target_body ?? '?'} ${receipt.status ?? '?'}${reason}`);
  }

  const text = lines.join('\n');
  return text.length > 600 ? text.slice(text.length - 600) : text;
}
