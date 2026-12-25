import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createAvatarEngine } from '../src_vrm/index.mjs';
import { formatProprioception } from '../src_vrm/semantic/proprioception.mjs';

describe('proprioception', () => {
  it('keeps the snapshot free of joint streams', () => {
    const text = formatProprioception({
      state_version: 12,
      bodies: {
        vrm_main: { mode: 'chat', expression: 'neutral', active_action: 'left-向上举过头部' },
        lamp_living: { power: 'on' },
      },
      recent_receipts: [{ target_body: 'vrm_main', status: 'accepted', reason: 'executing left-向上举过头部' }],
    });
    assert.match(text, /state_version=12/);
    assert.match(text, /left-向上举过头部/);
    assert.match(text, /lamp power=on/);
    assert.doesNotMatch(text, /quat|quaternion|轨迹/);
  });

  it('feeds the latest body snapshot into the escalated local model', async () => {
    const engine = createAvatarEngine({
      enableRuleFallback: true,
      needleClient: {
        ready: true,
        lastError: null,
        snapshot() { return { ready: true }; },
        async complete(query) {
          if (query.includes('举')) {
            return {
              calls: [{ name: 'raise_arm', arguments: { side: 'left', height: 'high' } }],
              held: [],
              ms: 4,
            };
          }
          return { calls: [], held: [], reasoning: '闲聊', ms: 4 };
        },
        async close() {},
      },
    });
    const seen = [];
    engine.llmClient.planIntent = async (text, history, context) => {
      seen.push({ kind: 'slot0', text, history, context });
      return {
        source: 'stub',
        result: {
          operation: 'chat',
          base: { switchBase: false, intensity: 0.4, rest: false },
          intents: [],
        },
      };
    };
    engine.llmClient.generateDialogue = async (text, history, context) => {
      seen.push({ kind: 'slot1', text, history, context });
      return {
        source: 'stub',
        result: { reply: '你刚才让我举起左手。', expression: 'happy', gesture: 'none', engagement: 'short' },
      };
    };

    const raised = await engine.gateway.handleMessage('举起左手', {
      planner: 'needle',
      connectLlm: false,
    });
    const chat = await engine.gateway.handleMessage('我刚才让你做什么了', {
      planner: 'needle',
      connectLlm: true,
    });

    assert.equal(raised.slot1Called, false);
    assert.equal(chat.escalated, true);
    assert.equal(chat.reply, '你刚才让我举起左手。');
    const slot0 = seen.find((item) => item.kind === 'slot0');
    const slot1 = seen.find((item) => item.kind === 'slot1');
    assert.match(slot0.context, /left-向上举过头部/);
    assert.match(slot1.context, /left-向上举过头部/);
    assert.match(JSON.stringify(slot0.history), /举起左手/);
  });
});
