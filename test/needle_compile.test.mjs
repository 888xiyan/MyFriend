import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileNeedleCalls } from '../src_vrm/semantic/needle_compile.mjs';
import { sanitizeIntentPayload } from '../src_vrm/gateway/firewall.mjs';

describe('needle compile', () => {
  it('splits both-arm raise into left and right whitelist intents', () => {
    const compiled = compileNeedleCalls([{ name: 'raise_arm', arguments: { side: 'both', height: 'mid' } }]);
    assert.equal(compiled.hit, true);
    assert.equal(compiled.operation, 'command');
    assert.deepEqual(compiled.intents.map((item) => item.side), ['left', 'right']);
    const cleaned = sanitizeIntentPayload(compiled);
    assert.deepEqual(cleaned.value.intents.map((item) => item.actionKey), [
      'left-向上举过头部',
      'right-向上举过头部',
    ]);
    assert.equal(cleaned.value.intents[0].height, 'mid');
  });

  it('maps wave and release_pose onto existing gateway operations', () => {
    const wave = compileNeedleCalls([{ name: 'wave', arguments: { side: 'left' } }]);
    assert.equal(wave.hit, true);
    assert.equal(sanitizeIntentPayload(wave).value.intents[0].actionKey, 'left-挥手');

    const release = compileNeedleCalls([{ name: 'release_pose', arguments: {} }]);
    assert.equal(release.hit, true);
    assert.equal(release.operation, 'release');
    assert.equal(release.intents.length, 0);
  });

  it('keeps lamp commands executable without VRM intents', () => {
    const compiled = compileNeedleCalls([{ name: 'set_lamp', arguments: { power: 'on' } }]);
    assert.equal(compiled.hit, true);
    assert.equal(compiled.lamp.power, 'on');
    assert.equal(compiled.intents.length, 0);
  });

  it('treats empty calls as a miss so the brain can take over', () => {
    const compiled = compileNeedleCalls([]);
    assert.equal(compiled.hit, false);
    assert.equal(compiled.reason, 'empty');
  });
});
