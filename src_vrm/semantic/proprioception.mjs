/**
 * 把低频 StateSnapshot（及可选的剧场 scene / actor_state 摘要）压成短文本，
 * 供 Slot 0 / Slot 1 下一轮读取。
 *
 * 规则：
 * - 只保留离散语义、灯状态、手部占用、场景摘要与最近回执，不包含关节、四元数或轨迹帧。
 * - 按区块分别限长，避免 scene.summary_text 把 state_version= / vrm 状态截掉。
 */

function clampText(raw, maxLen) {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

export function formatProprioception(snapshot, { scene = null, actorState = null } = {}) {
  const bodyLines = [];
  if (snapshot && typeof snapshot === 'object') {
    bodyLines.push(`state_version=${snapshot.state_version ?? '?'}`);
    const bodies = snapshot.bodies && typeof snapshot.bodies === 'object' ? snapshot.bodies : {};

    const vrm = bodies.vrm_main;
    if (vrm) {
      bodyLines.push(
        `vrm mode=${vrm.mode ?? 'unknown'} expression=${vrm.expression ?? 'neutral'} action=${vrm.active_action ?? 'none'}`,
      );
    }

    const lamp = bodies.lamp_living;
    if (lamp && lamp.power) {
      bodyLines.push(`lamp power=${lamp.power}`);
    }

    const receipts = Array.isArray(snapshot.recent_receipts) ? snapshot.recent_receipts.slice(-4) : [];
    for (const receipt of receipts) {
      const reason = receipt.reason ? ` ${receipt.reason}` : '';
      bodyLines.push(`receipt ${receipt.target_body ?? '?'} ${receipt.status ?? '?'}${reason}`);
    }
  }

  // 可选剧场 actor_state 离散摘要（不传四元数）
  const actorLines = [];
  if (actorState && typeof actorState === 'object') {
    const expr = actorState.expression ? `expression=${actorState.expression}` : null;
    const speaking = typeof actorState.is_speaking === 'boolean' ? `speaking=${actorState.is_speaking}` : null;
    const hands = actorState.hand_occupancy && typeof actorState.hand_occupancy === 'object'
      ? `hands left=${actorState.hand_occupancy.left ?? 'none'} right=${actorState.hand_occupancy.right ?? 'none'}`
      : null;
    const parts = [expr, speaking, hands].filter(Boolean);
    if (parts.length > 0) actorLines.push(`actor ${parts.join(' ')}`);
  }

  // 可选剧场 scene 低频语义摘要（独立限长）
  let sceneBlock = '';
  if (scene && typeof scene === 'object') {
    const lines = [];
    if (scene.scene_version !== undefined && scene.scene_version !== null) {
      lines.push(`scene_version=${scene.scene_version}`);
    }
    if (scene.summary_text) {
      lines.push(clampText(scene.summary_text, 480));
    } else if (Array.isArray(scene.props) && scene.props.length > 0) {
      for (const prop of scene.props.slice(0, 8)) {
        if (!prop || !prop.id) continue;
        const stateStr = prop.state && typeof prop.state === 'object'
          ? Object.entries(prop.state).map(([k, v]) => `${k}=${v}`).join(',')
          : '';
        lines.push(`prop ${prop.id}${stateStr ? ` ${stateStr}` : ''}`);
      }
    }
    sceneBlock = clampText(lines.join('\n'), 540);
  } else if (typeof scene === 'string' && scene.trim()) {
    sceneBlock = clampText(scene, 540);
  }

  const hasTheaterContext = actorLines.length > 0 || Boolean(sceneBlock);
  if (!hasTheaterContext) {
    const text = bodyLines.join('\n');
    return text.length > 600 ? text.slice(text.length - 600) : text;
  }

  const bodyBlock = clampText(bodyLines.join('\n'), 260);
  const actorBlock = clampText(actorLines.join('\n'), 160);
  return [bodyBlock, actorBlock, sceneBlock].filter(Boolean).join('\n');
}
