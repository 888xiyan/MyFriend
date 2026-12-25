import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  BASE_CODE_COUNT,
  BASE_FRAME_DIM,
  BASE_FRAMES_PER_CODE,
  EXPECTED_SKELETON_HASH,
  IDLE_SEGMENT_COUNT,
  validateAssetMetadata,
} from '../src_vrm/assets/schema.mjs';
import { TrajectoryStore } from '../src_vrm/assets/trajectory_store.mjs';
import { createAvatarEngine } from '../src_vrm/index.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const ASSET_DIR = resolve(ROOT, 'assets/motion');

describe('motion assets and explicit fallback', () => {
  it('hard-checks sample rate, bone count and skeleton hash', () => {
    assert.equal(validateAssetMetadata({
      sampleRateHz: 20,
      boneCount: 53,
      skeletonHash: EXPECTED_SKELETON_HASH,
    }), true);
    assert.throws(
      () => validateAssetMetadata({ sampleRateHz: 30, boneCount: 53 }),
      /Sample rate mismatch/,
    );
    assert.throws(
      () => validateAssetMetadata({ sampleRateHz: 20, boneCount: 52 }),
      /Bone count mismatch/,
    );
    assert.throws(
      () => validateAssetMetadata({
        sampleRateHz: 20,
        boneCount: 53,
        skeletonHash: 'deadbeefdeadbeef',
      }),
      /Skeleton hash mismatch/,
    );
  });

  it('loads real codes.bin, idle.bin and local clips', () => {
    const store = new TrajectoryStore();
    assert.equal(store.loadFromDirectorySync(ASSET_DIR), true);
    assert.equal(store.assetMode, 'real');
    assert.equal(store.baseCodes.length, BASE_CODE_COUNT * BASE_FRAMES_PER_CODE * BASE_FRAME_DIM);
    assert.equal(store.idleSegments.length, IDLE_SEGMENT_COUNT);
    assert.ok(store.localClips.has('left-挥手'));
    const idle = store.sampleIdle(3, 7);
    assert.equal(idle.rotations.length, 53);
  });

  it('reports assetMode real when assets and weights are present', async () => {
    const engine = createAvatarEngine({ enableRuleFallback: true });
    assert.equal(engine.assetMode, 'real');
    assert.equal(engine.weightsMode, 'real');
    await engine.gateway.close();
  });

  it('warns and marks fallback when assets are missing', async () => {
    const emptyDir = mkdtempSync(join(tmpdir(), 'myfriend-missing-assets-'));
    const warnings = [];
    const original = console.warn;
    console.warn = (...args) => warnings.push(args.join(' '));
    try {
      const engine = createAvatarEngine({
        enableRuleFallback: true,
        motionAssetDir: emptyDir,
      });
      assert.equal(engine.assetMode, 'fallback');
      assert.equal(engine.trajectoryStore.assetMode, 'fallback');
      assert.ok(warnings.some((line) => line.includes('assetMode=fallback')));
      await engine.gateway.close();
    } finally {
      console.warn = original;
    }
  });
});
