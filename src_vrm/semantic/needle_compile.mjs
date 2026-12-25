/**
 * 把 Needle 工具调用编译成网关现有的 Slot 0 意图结构。
 * 只执行 function_calls；suppressed_calls 视为未命中，交给大脑。
 */

const RAISE_ACTION = '向上举过头部';
const WAVE_ACTION = '挥手';

function armSides(side) {
  if (side === 'both') return ['left', 'right'];
  if (side === 'left' || side === 'right') return [side];
  return [];
}

function raiseIntent(side, height) {
  const resolvedHeight = height === 'mid' ? 'mid' : 'high';
  return {
    part: 'arm',
    side,
    action: RAISE_ACTION,
    height: resolvedHeight,
    amplitude: 0.95,
    speed: 1.0,
    hold: 2.6,
    delay: 0,
  };
}

function waveIntent(side) {
  return {
    part: 'arm',
    side,
    action: WAVE_ACTION,
    height: 'mid',
    amplitude: 0.9,
    speed: 1.1,
    hold: 2.6,
    delay: 0,
  };
}

function sideLabel(side) {
  if (side === 'left') return '左手';
  if (side === 'right') return '右手';
  if (side === 'both') return '双手';
  return '手臂';
}

/**
 * @param {Array<{name?: string, arguments?: object}>} calls
 * @returns {{ hit: boolean, operation: string, base: object, intents: object[], lamp: null | { power: 'on'|'off' }, reply: string, reason: string | null }}
 */
export function compileNeedleCalls(calls) {
  const list = Array.isArray(calls) ? calls.filter((item) => item && item.name) : [];
  if (list.length === 0) {
    return {
      hit: false,
      operation: 'chat',
      base: { switchBase: false, intensity: 0.4, rest: false },
      intents: [],
      lamp: null,
      reply: '',
      reason: 'empty',
    };
  }

  const intents = [];
  let lamp = null;
  let operation = 'command';
  const replies = [];

  for (const call of list.slice(0, 4)) {
    const name = call.name;
    const args = call.arguments && typeof call.arguments === 'object' ? call.arguments : {};

    if (name === 'raise_arm') {
      const sides = armSides(args.side);
      if (sides.length === 0) {
        return miss('raise_arm missing side');
      }
      for (const side of sides) intents.push(raiseIntent(side, args.height));
      replies.push(`好的，举起${sideLabel(args.side)}。`);
      continue;
    }

    if (name === 'wave') {
      const sides = armSides(args.side);
      if (sides.length === 0) {
        return miss('wave missing side');
      }
      for (const side of sides) intents.push(waveIntent(side));
      replies.push(`好的，${sideLabel(args.side)}挥一挥。`);
      continue;
    }

    if (name === 'release_pose') {
      operation = 'release';
      replies.push('好的，已经放下手臂，回到待机。');
      continue;
    }

    if (name === 'set_lamp') {
      if (args.power !== 'on' && args.power !== 'off') {
        return miss('set_lamp missing power');
      }
      lamp = { power: args.power };
      replies.push(args.power === 'on' ? '客厅灯已打开。' : '客厅灯已关闭。');
      continue;
    }

    return miss(`unsupported tool: ${name}`);
  }

  if (operation === 'release' && (intents.length > 0 || lamp)) {
    return miss('release_pose cannot mix with other tools');
  }

  if (operation !== 'release' && intents.length === 0 && !lamp) {
    return miss('no executable action');
  }

  return {
    hit: true,
    operation: lamp && intents.length === 0 ? 'command' : operation,
    base: {
      switchBase: operation === 'release',
      intensity: operation === 'release' ? 0.35 : 0.65,
      rest: operation === 'release',
    },
    intents: operation === 'release' ? [] : intents.slice(0, 4),
    lamp,
    reply: replies.join(''),
    reason: null,
  };
}

function miss(reason) {
  return {
    hit: false,
    operation: 'unsupported',
    base: { switchBase: false, intensity: 0.4, rest: false },
    intents: [],
    lamp: null,
    reply: '',
    reason,
  };
}
