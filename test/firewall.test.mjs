import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sanitizeDialoguePayload, sanitizeIntentPayload } from '../src_vrm/gateway/firewall.mjs';

describe('gateway firewall', () => {
  it('keeps whitelist actions and drops unknown ones', () => {
    const ok = sanitizeIntentPayload({
      operation: 'command',
      base: { switchBase: false, intensity: 0.4, rest: false },
      intents: [{ part: 'arm', side: 'left', action: '向上举过头部', height: 'high', amplitude: 0.9, speed: 1, hold: 0, delay: 0 }],
    });
    assert.equal(ok.ok, true);
    assert.equal(ok.value.intents.length, 1);
    assert.equal(ok.value.intents[0].actionKey, 'left-向上举过头部');

    const blocked = sanitizeIntentPayload({
      operation: 'command',
      base: {},
      intents: [{ part: 'body', side: 'center', action: '后空翻', height: 'high' }],
    });
    assert.equal(blocked.value.intents.length, 0);
  });

  it('clamps numeric bounds and unknown enums', () => {
    const cleaned = sanitizeIntentPayload({
      operation: 'nope',
      base: { intensity: 9, rest: 1 },
      intents: [{
        part: 'arm',
        side: 'left',
        action: '挥手',
        height: 'mid',
        amplitude: 8,
        speed: 0.01,
        hold: 99,
        delay: -3,
      }],
    });
    assert.equal(cleaned.value.operation, 'unsupported');
    assert.equal(cleaned.value.base.intensity, 1);
    assert.equal(cleaned.value.intents[0].amplitude, 1.2);
    assert.equal(cleaned.value.intents[0].speed, 0.3);
    assert.equal(cleaned.value.intents[0].hold, 10);
    assert.equal(cleaned.value.intents[0].delay, 0);
  });

  it('sanitizes dialogue payloads', () => {
    const dlg = sanitizeDialoguePayload({
      reply: '你好',
      expression: 'happy',
      gesture: 'left_wave',
      engagement: 'short',
    });
    assert.equal(dlg.ok, true);
    assert.equal(dlg.value.expression, 'happy');
    const fallback = sanitizeDialoguePayload({ expression: 'rage', gesture: 'spin' });
    assert.equal(fallback.value.expression, 'neutral');
    assert.equal(fallback.value.gesture, 'none');
  });
});
