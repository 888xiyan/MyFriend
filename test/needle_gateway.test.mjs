import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createAvatarEngine } from '../src_vrm/index.mjs';

function mockNeedle(handler) {
  return {
    ready: true,
    lastError: null,
    snapshot() {
      return { ready: true, weights: 'mock.cact' };
    },
    async complete(query) {
      return handler(query);
    },
    async close() {},
  };
}

describe('needle gateway routing', () => {
  it('executes Needle raise without calling Slot 1', async () => {
    const engine = createAvatarEngine({
      enableRuleFallback: true,
      needleClient: mockNeedle(async () => ({
        calls: [{ name: 'raise_arm', arguments: { side: 'left', height: 'high' } }],
        held: [],
        reasoning: '左手',
        ms: 12.5,
      })),
    });
    const resp = await engine.gateway.handleMessage('举起左手', {
      planner: 'needle',
      connectLlm: false,
    });
    assert.equal(resp.ok, true);
    assert.equal(resp.slot0Source, 'needle');
    assert.equal(resp.slot1Called, false);
    assert.equal(resp.escalated, false);
    assert.deepEqual(resp.actions, ['left-向上举过头部']);
  });

  it('does not escalate empty Needle calls when local model is disconnected', async () => {
    const engine = createAvatarEngine({
      enableRuleFallback: true,
      needleClient: mockNeedle(async () => ({
        calls: [],
        held: [],
        reasoning: '闲聊',
        ms: 9.1,
      })),
    });
    const resp = await engine.gateway.handleMessage('你好呀，今天好开心', {
      planner: 'needle',
      connectLlm: false,
    });
    assert.equal(resp.ok, true);
    assert.equal(resp.operation, 'chat');
    assert.equal(resp.slot1Called, false);
    assert.equal(resp.escalated, false);
    assert.match(resp.reply, /本地模型/);
  });

  it('escalates empty Needle calls to the local model path', async () => {
    const engine = createAvatarEngine({
      enableRuleFallback: true,
      needleClient: mockNeedle(async () => ({
        calls: [],
        held: [],
        reasoning: '闲聊',
        ms: 8.4,
      })),
    });
    const resp = await engine.gateway.handleMessage('你好呀，今天好开心', {
      planner: 'needle',
      connectLlm: true,
    });
    assert.equal(resp.ok, true);
    assert.equal(resp.escalated, true);
    assert.equal(resp.operation, 'chat');
    assert.equal(resp.slot1Called, true);
  });

  it('preempts a held arm command when interrupt is set', async () => {
    const engine = createAvatarEngine({
      enableRuleFallback: true,
      needleClient: mockNeedle(async (query) => ({
        calls: query.includes('挥')
          ? [{ name: 'wave', arguments: { side: 'left' } }]
          : [{ name: 'raise_arm', arguments: { side: 'left', height: 'high' } }],
        held: [],
        ms: 8.1,
      })),
    });
    const first = await engine.gateway.handleMessage('举起左手', {
      planner: 'needle',
      connectLlm: false,
    });
    const blocked = await engine.gateway.handleMessage('左手挥一挥', {
      planner: 'needle',
      connectLlm: false,
      interrupt: false,
    });
    const preempted = await engine.gateway.handleMessage('左手挥一挥', {
      planner: 'needle',
      connectLlm: false,
      interrupt: true,
    });
    assert.deepEqual(first.actions, ['left-向上举过头部']);
    assert.deepEqual(blocked.actions, []);
    assert.equal(blocked.receipts[0].status, 'busy');
    assert.deepEqual(preempted.actions, ['left-挥手']);
    assert.equal(preempted.receipts[0].status, 'accepted');
    engine.gateway.releaseNow();
    const afterRelease = await engine.gateway.handleMessage('举起左手', {
      planner: 'needle',
      connectLlm: false,
    });
    assert.deepEqual(afterRelease.actions, ['left-向上举过头部']);
  });

  it('turns the living-room lamp through NeuralHub', async () => {
    const engine = createAvatarEngine({
      enableRuleFallback: true,
      needleClient: mockNeedle(async () => ({
        calls: [{ name: 'set_lamp', arguments: { power: 'on' } }],
        held: [],
        ms: 7.2,
      })),
    });
    const resp = await engine.gateway.handleMessage('打开客厅灯', {
      planner: 'needle',
      connectLlm: false,
    });
    assert.equal(resp.ok, true);
    assert.equal(resp.lamp.power, 'on');
    assert.equal(engine.virtualLamp.power, 'on');
  });
});
