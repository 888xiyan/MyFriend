import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseTaggedSegments,
  StreamingSegmentParser,
} from '../src_vrm/semantic/segment_parser.mjs';

test('parseTaggedSegments splits inline tags and binds turn_id / epoch / seg_id', () => {
  const segs = parseTaggedSegments(
    '[exp:gentle][g:right_wave]没关系，我们慢慢来。[exp:happy]你今天想先聊什么？',
    { turnId: 't1', epoch: 7 },
  );
  assert.equal(segs.length, 2);
  assert.deepEqual(segs[0], {
    turn_id: 't1',
    epoch: 7,
    seg_id: 0,
    text: '没关系，我们慢慢来。',
    expression: 'gentle',
    gesture: 'right_wave',
  });
  assert.deepEqual(segs[1], {
    turn_id: 't1',
    epoch: 7,
    seg_id: 1,
    text: '你今天想先聊什么？',
    expression: 'happy',
    gesture: 'none',
  });
});

test('StreamingSegmentParser handles tags split across chunks and ignores invalid labels', () => {
  const p = new StreamingSegmentParser({ turnId: 't2', epoch: 3, defaultExpression: 'gentle' });
  const collected = [];
  const chunks = ['[exp:exci', 'ted][g:bad_gesture]太', '棒了！[exp:not_a_real_exp]继续说', '吧'];
  for (const ch of chunks) collected.push(...p.push(ch));
  collected.push(...p.flush());

  assert.equal(collected.length, 2);
  assert.equal(collected[0].expression, 'excited');
  assert.equal(collected[0].gesture, 'none');
  assert.equal(collected[0].text, '太棒了！');
  // Invalid expression preserves previous valid expression
  assert.equal(collected[1].expression, 'excited');
  assert.equal(collected[1].text, '继续说吧');
});
