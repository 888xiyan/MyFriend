/**
 * 轻量剧场 3D 组件：站在圆形手办展示台（Pedestal）上的人物。
 * 支持：
 * - 自动加载演员包 .vrm（或本地拖入 .vrm），无模型时使用精致的程序化人偶
 * - 呼吸待机、自然眨眼（含双连眨）、眼球微动与 13 情绪 VA 指数平滑（0.26s）
 * - 挥手 / 举手 / 待机 / 气球下落跳跃接球残差
 * - Edge TTS + Web Audio AnalyserNode 实时五元音口型与字幕边界高亮
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';

const LIP_CHANNELS = ['aa', 'ih', 'ou', 'ee', 'oh'];
const MOUTH_AFFECTED = new Set(['happy', 'angry', 'sad', 'relaxed', 'surprised']);

export const EXPRESSION_PRESETS = {
  neutral: { neutral: 1.0 },
  happy: { happy: 0.9 },
  excited: { happy: 1.0, surprised: 0.25 },
  gentle: { happy: 0.55, relaxed: 0.45 },
  shy: { happy: 0.35, relaxed: 0.3, blink: 0.15 },
  surprised: { surprised: 0.95 },
  confused: { sad: 0.2, surprised: 0.3 },
  thinking: { neutral: 0.6, relaxed: 0.3 },
  sad: { sad: 0.85 },
  worried: { sad: 0.6, surprised: 0.2 },
  annoyed: { angry: 0.75 },
  sleepy: { relaxed: 0.7, blink: 0.6 },
  proud: { happy: 0.65, angry: 0.15 },
};

const PEDESTAL_TOP_Y = 0.16;

function normalizeLip(raw) {
  const out = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
  let sum = 0;
  for (const ch of LIP_CHANNELS) {
    const v = Math.max(0, Math.min(1, Number(raw[ch]) || 0));
    out[ch] = v;
    sum += v;
  }
  if (sum > 1) {
    const s = 1 / sum;
    for (const ch of LIP_CHANNELS) out[ch] *= s;
  }
  return out;
}

function escapeHtml(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export class FigurineTheater {
  constructor({ canvas, container, modelChip, fpsChip, subtitleEl }) {
    this.canvas = canvas;
    this.container = container;
    this.modelChip = modelChip;
    this.fpsChip = fpsChip;
    this.subtitleEl = subtitleEl;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(32, 1, 0.1, 50);
    this.camera.position.set(0, 1.32, 3.15);

    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.target.set(0, 0.98, 0);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 1.2;
    this.controls.maxDistance = 6.0;
    this.controls.maxPolarAngle = Math.PI * 0.56;
    this.controls.update();

    this.actorGroup = new THREE.Group();
    this.actorGroup.position.y = PEDESTAL_TOP_Y;
    this.scene.add(this.actorGroup);

    this.rig = null;
    this.vrm = null;
    this.action = 'idle';
    this.actionTime = 0;
    this.sparseClip = null; // { patch, elapsedMs, durationMs }
    this.armBlend = { lUpperZ: 0, rUpperZ: 0, lUpperX: 0, rUpperX: 0, lLowerZ: 0, rLowerZ: 0 };
    this.expression = 'neutral';
    this.exprWeights = { neutral: 1, happy: 0, angry: 0, sad: 0, relaxed: 0, surprised: 0, blink: 0 };
    this.blinkTimer = 2.8;
    this.blinkPhase = 0;
    this.blinkDur = 0.15;
    this.isBlinking = false;
    this.pendingDouble = false;
    this.gaze = { yaw: 0, pitch: 0 };
    this.targetGaze = { yaw: 0, pitch: 0 };
    this.gazeTimer = 1.4;

    this.balloon = null;
    this.balloonActive = false;
    this.balloonTime = 0;

    // Audio / Lip-sync
    this.audioCtx = null;
    this.analyser = null;
    this.timeBytes = null;
    this.freqBytes = null;
    this.audioSource = null;
    this.ttsEpoch = 0;
    this.ttsAbort = null;
    this.playing = false;
    this.segStartAudioTime = 0;
    this.virtualStartMs = 0;
    this.virtualDurationMs = 0;
    this.speechText = '';
    this.boundaries = [];
    this.lipWeights = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };

    this.rafId = null;
    this.running = false;
    this.lastTime = 0;
    this.fpsFrames = 0;
    this.fpsTimer = 0;

    this.#buildStudioAndPedestal();
    this.#buildProceduralRig();
    this.#bindResizeAndDrop();
    this.resize();
  }

  #buildStudioAndPedestal() {
    // Soft studio lighting
    const hemi = new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 1.15);
    this.scene.add(hemi);

    const key = new THREE.DirectionalLight(0xffffff, 1.65);
    key.position.set(2.2, 3.8, 2.8);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.near = 0.5;
    key.shadow.camera.far = 12;
    this.scene.add(key);

    const rim = new THREE.DirectionalLight(0x38bdf8, 0.9);
    rim.position.set(-2.5, 2.4, -2.2);
    this.scene.add(rim);

    const warmFill = new THREE.PointLight(0xf472b6, 0.45, 7);
    warmFill.position.set(1.6, 1.2, -1.6);
    this.scene.add(warmFill);

    // Subtle ground disk beneath the stand
    const floorGeo = new THREE.CircleGeometry(6, 48);
    const floorMat = new THREE.MeshStandardMaterial({ color: 0x0b1220, roughness: 0.9, metalness: 0.05 });
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    this.scene.add(floor);

    // Circular figurine display stand (手办台)
    const baseMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.32, metalness: 0.45 });
    const topMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.22, metalness: 0.6 });
    const ringMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x0ea5e9,
      emissiveIntensity: 0.95,
      roughness: 0.2,
    });

    const lowerTier = new THREE.Mesh(new THREE.CylinderGeometry(0.66, 0.72, 0.08, 64), baseMat);
    lowerTier.position.y = 0.04;
    lowerTier.receiveShadow = true;
    lowerTier.castShadow = true;
    this.scene.add(lowerTier);

    const upperTier = new THREE.Mesh(new THREE.CylinderGeometry(0.56, 0.61, 0.08, 64), topMat);
    upperTier.position.y = 0.12;
    upperTier.receiveShadow = true;
    upperTier.castShadow = true;
    this.scene.add(upperTier);

    const glowRing = new THREE.Mesh(new THREE.TorusGeometry(0.575, 0.008, 12, 72), ringMat);
    glowRing.rotation.x = Math.PI / 2;
    glowRing.position.y = 0.158;
    this.scene.add(glowRing);

    // Subtle polar stage rings on top of the stand
    const innerRing = new THREE.Mesh(
      new THREE.RingGeometry(0.32, 0.33, 64),
      new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.25, side: THREE.DoubleSide }),
    );
    innerRing.rotation.x = -Math.PI / 2;
    innerRing.position.y = PEDESTAL_TOP_Y + 0.001;
    this.scene.add(innerRing);

    // Balloon prop for mini-theater jump-catch event
    this.balloon = new THREE.Mesh(
      new THREE.SphereGeometry(0.13, 24, 24),
      new THREE.MeshStandardMaterial({
        color: 0xf472b6,
        emissive: 0x9d174d,
        emissiveIntensity: 0.38,
        roughness: 0.22,
      }),
    );
    this.balloon.visible = false;
    this.balloon.castShadow = true;
    this.scene.add(this.balloon);
  }

  #clearActorGroup() {
    while (this.actorGroup.children.length > 0) {
      this.actorGroup.remove(this.actorGroup.children[0]);
    }
    this.vrm = null;
    this.rig = null;
  }

  #buildProceduralRig() {
    this.#clearActorGroup();
    const root = new THREE.Group();
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.38, metalness: 0.08 });
    const accentMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.32, metalness: 0.2 });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.55 });
    const skinMat = new THREE.MeshStandardMaterial({ color: 0xfde6d8, roughness: 0.55 });

    const hips = new THREE.Group();
    hips.position.y = 0.88;
    root.add(hips);

    const pelvis = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.125, 0.16, 20), darkMat);
    hips.add(pelvis);

    const spine = new THREE.Group();
    spine.position.y = 0.08;
    hips.add(spine);

    const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.135, 0.105, 0.36, 20), bodyMat);
    torso.position.y = 0.18;
    torso.castShadow = true;
    spine.add(torso);

    const collar = new THREE.Mesh(new THREE.TorusGeometry(0.115, 0.018, 12, 24), accentMat);
    collar.rotation.x = Math.PI / 2;
    collar.position.y = 0.34;
    spine.add(collar);

    // Head + face
    const head = new THREE.Group();
    head.position.y = 0.48;
    spine.add(head);

    const skull = new THREE.Mesh(new THREE.SphereGeometry(0.135, 28, 24), skinMat);
    skull.castShadow = true;
    head.add(skull);

    const hair = new THREE.Mesh(
      new THREE.SphereGeometry(0.142, 24, 18, 0, Math.PI * 2, 0, Math.PI * 0.62),
      darkMat,
    );
    hair.position.set(0, 0.015, -0.01);
    head.add(hair);

    const eyeMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.2 });
    const leftEye = new THREE.Mesh(new THREE.SphereGeometry(0.019, 14, 14), eyeMat);
    leftEye.position.set(0.048, 0.01, 0.118);
    head.add(leftEye);

    const rightEye = new THREE.Mesh(new THREE.SphereGeometry(0.019, 14, 14), eyeMat);
    rightEye.position.set(-0.048, 0.01, 0.118);
    head.add(rightEye);

    const mouth = new THREE.Mesh(
      new THREE.BoxGeometry(0.046, 0.012, 0.012),
      new THREE.MeshStandardMaterial({ color: 0xf43f5e, roughness: 0.4 }),
    );
    mouth.position.set(0, -0.048, 0.122);
    head.add(mouth);

    // Arms
    const makeArm = (side) => {
      const s = side === 'left' ? 1 : -1;
      const upper = new THREE.Group();
      upper.position.set(s * 0.175, 0.31, 0);
      spine.add(upper);

      const upperMesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.036, 0.2, 8, 12), bodyMat);
      upperMesh.position.y = -0.12;
      upperMesh.castShadow = true;
      upper.add(upperMesh);

      const lower = new THREE.Group();
      lower.position.y = -0.25;
      upper.add(lower);

      const lowerMesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.031, 0.19, 8, 12), skinMat);
      lowerMesh.position.y = -0.11;
      lowerMesh.castShadow = true;
      lower.add(lowerMesh);

      return { upper, lower };
    };
    const leftArm = makeArm('left');
    const rightArm = makeArm('right');

    // Legs
    const makeLeg = (side) => {
      const s = side === 'left' ? 1 : -1;
      const upper = new THREE.Group();
      upper.position.set(s * 0.075, -0.08, 0);
      hips.add(upper);

      const upperMesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.046, 0.32, 8, 12), darkMat);
      upperMesh.position.y = -0.2;
      upperMesh.castShadow = true;
      upper.add(upperMesh);

      const lower = new THREE.Group();
      lower.position.y = -0.4;
      upper.add(lower);

      const lowerMesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.038, 0.32, 8, 12), bodyMat);
      lowerMesh.position.y = -0.19;
      lowerMesh.castShadow = true;
      lower.add(lowerMesh);

      const shoe = new THREE.Mesh(new THREE.BoxGeometry(0.085, 0.045, 0.15), accentMat);
      shoe.position.set(0, -0.375, 0.035);
      shoe.castShadow = true;
      lower.add(shoe);

      return { upper, lower };
    };
    const leftLeg = makeLeg('left');
    const rightLeg = makeLeg('right');

    this.actorGroup.add(root);
    this.rig = {
      type: 'procedural',
      restHipY: 0.88,
      hips,
      spine,
      head,
      leftArm,
      rightArm,
      leftLeg,
      rightLeg,
      leftEye,
      rightEye,
      mouth,
    };
    if (this.modelChip) this.modelChip.textContent = '程序化手办人偶';
  }

  async loadVRM(url, label = 'VRM 模型') {
    const loader = new GLTFLoader();
    loader.register((parser) => new VRMLoaderPlugin(parser));
    try {
      const gltf = await loader.loadAsync(url);
      const vrm = gltf.userData.vrm;
      if (!vrm) throw new Error('未检测到有效 VRM 数据');
      VRMUtils.removeUnnecessaryVertices?.(gltf.scene);
      VRMUtils.removeUnnecessaryJoints?.(gltf.scene);

      this.#clearActorGroup();
      vrm.scene.rotation.y = Math.PI;
      vrm.scene.traverse((obj) => {
        if (obj.isMesh) {
          obj.castShadow = true;
          obj.receiveShadow = true;
        }
      });
      this.actorGroup.add(vrm.scene);
      this.vrm = vrm;
      const hips = vrm.humanoid?.getNormalizedBoneNode('hips');
      this.rig = { type: 'vrm', restHipY: hips ? hips.position.y : 0.92 };
      if (this.modelChip) this.modelChip.textContent = label;
      return true;
    } catch (err) {
      console.warn('VRM load failed, keeping procedural figurine:', err);
      this.#buildProceduralRig();
      return false;
    }
  }

  setExpression(expr) {
    if (EXPRESSION_PRESETS[expr]) this.expression = expr;
  }

  setAction(action) {
    this.action = action;
    this.actionTime = 0;
    if (action === 'idle') this.sparseClip = null;
  }

  /**
   * 播放后端 P1 下发的 sparse_frames（仅对 bone_mask 内骨骼做四元数 slerp，不影响呼吸/表情/嘴型）。
   */
  playSparseFrames(motionPatch) {
    if (!motionPatch || !Array.isArray(motionPatch.frames) || motionPatch.frames.length === 0) {
      return false;
    }
    const lastFrame = motionPatch.frames[motionPatch.frames.length - 1];
    const durationMs = Math.max(200, Number(lastFrame.t_ms) || (motionPatch.frames.length * 50));
    this.sparseClip = {
      patch: motionPatch,
      elapsedMs: 0,
      durationMs,
    };
    return true;
  }

  triggerBalloonDrop() {
    this.#ensureAudio(); // 必须在用户点击同步栈内激活 AudioContext
    this.balloonActive = true;
    this.balloonTime = 0;
    this.balloonCaught = false;
    this.balloon.visible = true;
    this.balloon.scale.setScalar(1);
    this.balloon.position.set(-0.34, 2.45, 0.22); // 对齐角色右臂(-X)正前方
    this.setExpression('excited');
    this.speak('哇！有气球落下来啦，我来接住！');
  }

  #ensureAudio() {
    if (!this.audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      this.audioCtx = new AC();
      this.analyser = this.audioCtx.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.smoothingTimeConstant = 0.6;
      this.timeBytes = new Uint8Array(this.analyser.fftSize);
      this.freqBytes = new Uint8Array(this.analyser.frequencyBinCount);
      this.analyser.connect(this.audioCtx.destination);
    }
    if (this.audioCtx.state === 'suspended') this.audioCtx.resume().catch(() => {});
    return this.audioCtx;
  }

  stopSpeech() {
    this.ttsEpoch += 1;
    if (this.ttsAbort) {
      this.ttsAbort.abort();
      this.ttsAbort = null;
    }
    if (this.audioSource) {
      try { this.audioSource.stop(); } catch (_) {}
      try { this.audioSource.disconnect(); } catch (_) {}
      this.audioSource = null;
    }
    this.playing = false;
    this.boundaries = [];
    this.virtualDurationMs = 0;
  }

  #renderSubtitle(elapsedMs) {
    if (!this.subtitleEl || !this.speechText) return;
    if (!this.boundaries.length) {
      this.subtitleEl.textContent = this.speechText;
      return;
    }
    let activeIdx = -1;
    for (let i = 0; i < this.boundaries.length; i++) {
      const b = this.boundaries[i];
      const off = b.offsetMs ?? b.offset_ms ?? 0;
      const dur = Math.max(80, b.durationMs ?? b.duration_ms ?? 0);
      if (elapsedMs >= off && elapsedMs <= off + dur) {
        activeIdx = i;
        break;
      }
      if (elapsedMs > off + dur) activeIdx = i;
    }
    if (activeIdx < 0) {
      this.subtitleEl.textContent = this.speechText;
      return;
    }
    const word = String(this.boundaries[activeIdx].text || '').trim();
    const pos = word ? this.speechText.indexOf(word) : -1;
    if (pos >= 0) {
      this.subtitleEl.innerHTML =
        escapeHtml(this.speechText.slice(0, pos)) +
        `<span class="subtitle-active">${escapeHtml(word)}</span>` +
        escapeHtml(this.speechText.slice(pos + word.length));
    } else {
      this.subtitleEl.textContent = this.speechText;
    }
  }

  async speak(text, { voice = null } = {}) {
    const clean = String(text || '').trim();
    const speakText = clean
      .replace(/<think>[\s\S]*?<\/think>/gi, '')
      .replace(/\[(?:exp|g|act):[a-zA-Z0-9_-]+\]/gi, '')
      .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, '')
      .replace(/\s+/g, ' ')
      .trim();
    this.#ensureAudio(); // 必须在用户手势同步栈内唤醒，否则 await fetch 后会被浏览器静音挂起
    this.stopSpeech();
    if (!clean) return;
    const myEpoch = this.ttsEpoch;
    this.speechText = clean;
    if (this.subtitleEl) this.subtitleEl.textContent = clean;
    if (!speakText) return;

    const ctrl = new AbortController();
    this.ttsAbort = ctrl;
    try {
      const resp = await fetch('/api/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: speakText, voice }),
        signal: ctrl.signal,
      });
      const data = await resp.json();
      if (myEpoch !== this.ttsEpoch) return;
      if (!data.ok || !data.audioBase64) {
        this.boundaries = Array.isArray(data.boundaries) ? data.boundaries : [];
        this.virtualStartMs = performance.now();
        this.virtualDurationMs = Number(data.estimatedDurationMs) || Math.max(900, clean.length * 220);
        this.playing = true;
        return;
      }
      const ctx = this.#ensureAudio();
      if (!ctx) return;
      const bin = atob(data.audioBase64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const audioBuf = await ctx.decodeAudioData(bytes.buffer.slice(0));
      if (myEpoch !== this.ttsEpoch) return;

      const src = ctx.createBufferSource();
      src.buffer = audioBuf;
      src.connect(this.analyser);
      src.onended = () => {
        if (myEpoch !== this.ttsEpoch) return;
        this.audioSource = null;
        this.playing = false;
        if (this.subtitleEl) this.subtitleEl.textContent = this.speechText;
      };
      this.audioSource = src;
      this.boundaries = Array.isArray(data.boundaries) ? data.boundaries : [];
      this.segStartAudioTime = ctx.currentTime;
      this.playing = true;
      src.start(0);
    } catch (err) {
      if (err?.name !== 'AbortError' && this.subtitleEl) {
        this.subtitleEl.textContent = clean;
      }
    } finally {
      if (this.ttsAbort === ctrl) this.ttsAbort = null;
    }
  }

  #stepLipSync(dt) {
    let target = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
    if (this.playing && this.audioSource && this.analyser) {
      this.analyser.getByteTimeDomainData(this.timeBytes);
      this.analyser.getByteFrequencyData(this.freqBytes);
      let sq = 0;
      for (let i = 0; i < this.timeBytes.length; i++) {
        const c = (this.timeBytes[i] - 128) / 128;
        sq += c * c;
      }
      const rms = Math.sqrt(sq / this.timeBytes.length);
      if (rms >= 0.012) {
        const open = Math.max(0, Math.min(1, (rms - 0.012) * 4.5));
        const fn = this.freqBytes.length;
        let low = 0, mid = 0, high = 0;
        const lEnd = Math.max(1, Math.floor(fn * 0.14));
        const mEnd = Math.max(lEnd + 1, Math.floor(fn * 0.45));
        for (let i = 0; i < fn; i++) {
          const v = this.freqBytes[i] / 255;
          if (i < lEnd) low += v;
          else if (i < mEnd) mid += v;
          else high += v;
        }
        low /= lEnd; mid /= mEnd - lEnd; high /= Math.max(1, fn - mEnd);
        const sum = low + mid + high;
        if (sum > 1e-6) {
          target = normalizeLip({
            aa: open * (0.25 + (mid / sum) * 0.85),
            oh: open * ((low / sum) * 0.85),
            ou: open * ((low / sum) * 0.35),
            ee: open * ((high / sum) * 0.6 + (mid / sum) * 0.2),
            ih: open * ((high / sum) * 0.55),
          });
        }
      }
      this.#renderSubtitle(Math.max(0, (this.audioCtx.currentTime - this.segStartAudioTime) * 1000));
    } else if (this.playing && this.virtualDurationMs > 0) {
      const elapsed = performance.now() - this.virtualStartMs;
      this.#renderSubtitle(elapsed);
      // 无音频/降级模式下仍用音节节奏包络驱动嘴型，确保字幕与口型联动
      const tSec = elapsed / 1000;
      const syllable = Math.max(0, Math.sin(tSec * 15.0) * 0.6 + Math.sin(tSec * 6.5) * 0.4);
      target = normalizeLip({
        aa: syllable * 0.72,
        oh: syllable * (0.22 + 0.15 * Math.sin(tSec * 4.2)),
        ee: syllable * (0.18 + 0.12 * Math.cos(tSec * 5.1)),
      });
      if (elapsed >= this.virtualDurationMs) {
        this.playing = false;
        this.virtualDurationMs = 0;
        if (this.subtitleEl) this.subtitleEl.textContent = this.speechText;
      }
    }

    for (const ch of LIP_CHANNELS) {
      const p = this.lipWeights[ch];
      const t = target[ch];
      const rate = t > p ? 18 : 10;
      const alpha = 1 - Math.exp(-rate * dt);
      let n = p + (t - p) * alpha;
      if (n < 0.002) n = 0;
      this.lipWeights[ch] = n;
    }
    this.lipWeights = normalizeLip(this.lipWeights);
  }

  #stepExpressions(dt) {
    const preset = EXPRESSION_PRESETS[this.expression] || EXPRESSION_PRESETS.neutral;
    const smoothAlpha = 1 - Math.exp(-dt / 0.26);

    if (this.isBlinking) {
      this.blinkPhase += dt;
      if (this.blinkPhase >= this.blinkDur) {
        this.isBlinking = false;
        this.blinkPhase = 0;
        if (this.pendingDouble) {
          this.pendingDouble = false;
          this.blinkTimer = 0.09;
        } else {
          this.blinkTimer = 2.5 + Math.random() * 3.0;
        }
      }
    } else {
      this.blinkTimer -= dt;
      if (this.blinkTimer <= 0) {
        this.isBlinking = true;
        this.blinkPhase = 0;
        this.blinkDur = 0.14 + Math.random() * 0.04;
        this.pendingDouble = Math.random() < 0.15;
      }
    }
    const blinkWave = this.isBlinking ? Math.sin((this.blinkPhase / this.blinkDur) * Math.PI) : 0;
    const baseBlink = preset.blink || 0;
    this.exprWeights.blink = Math.min(1, baseBlink + (1 - baseBlink) * blinkWave);

    for (const k of ['neutral', 'happy', 'angry', 'sad', 'relaxed', 'surprised']) {
      this.exprWeights[k] += ((preset[k] || 0) - this.exprWeights[k]) * smoothAlpha;
    }

    this.gazeTimer -= dt;
    if (this.gazeTimer <= 0) {
      const amp = this.playing ? 0.055 : 0.032;
      this.targetGaze.yaw = (Math.random() * 2 - 1) * amp;
      this.targetGaze.pitch = (Math.random() * 2 - 1) * amp * 0.6;
      this.gazeTimer = this.playing ? 0.8 + Math.random() * 1.0 : 1.6 + Math.random() * 2.0;
    }
    const gAlpha = 1 - Math.exp(-dt / 0.12);
    this.gaze.yaw += (this.targetGaze.yaw - this.gaze.yaw) * gAlpha;
    this.gaze.pitch += (this.targetGaze.pitch - this.gaze.pitch) * gAlpha;
  }

  #stepMotion(dt, nowSec) {
    this.actionTime += dt;
    let jumpY = 0;
    let kneeBend = 0;
    let spinePitch = 0;
    let catchBlend = 0;

    if (this.balloonActive && this.balloon) {
      this.balloonTime += dt;
      const t = Math.min(1, this.balloonTime / 1.8);
      if (t < 0.24) {
        // 起跳蓄力下蹲
        const u = Math.sin((t / 0.24) * Math.PI);
        jumpY = -0.08 * u;
        kneeBend = 0.42 * u;
        spinePitch = 0.16 * u;
        catchBlend = (t / 0.24) * 0.35;
        this.balloon.position.y = 2.45 - t * 0.9;
      } else if (t < 0.78) {
        // 抛物线腾空 + 右臂高举接球
        const u = (t - 0.24) / 0.54;
        const arc = 4 * u * (1 - u);
        jumpY = 0.32 * arc;
        kneeBend = 0.12 * (1 - arc);
        spinePitch = -0.1 * arc;
        catchBlend = Math.min(1, 0.35 + u * 1.4);
        if (u >= 0.45) {
          this.balloonCaught = true;
        }
        if (this.balloonCaught) {
          // 接住后随人物高度轻微弹动并缩小收起
          this.balloon.position.set(-0.34, 1.98 + jumpY * 0.9, 0.22);
        } else {
          this.balloon.position.set(-0.34, 2.23 - (u * 0.22) + Math.sin(t * Math.PI * 3) * 0.02, 0.22);
        }
      } else {
        // 落地缓冲回稳
        const u = Math.sin(((t - 0.78) / 0.22) * Math.PI);
        jumpY = -0.06 * u;
        kneeBend = 0.34 * u;
        spinePitch = 0.1 * u;
        catchBlend = Math.max(0, 1 - (t - 0.78) / 0.22);
        this.balloon.scale.setScalar(Math.max(0.01, 1 - (t - 0.78) / 0.22));
        this.balloon.position.set(-0.34, 1.92 + jumpY, 0.22);
      }
      if (t >= 1) {
        this.balloonActive = false;
        this.balloonCaught = false;
        this.balloon.visible = false;
        this.balloon.scale.setScalar(1);
      }
    }

    const lipSum = LIP_CHANNELS.reduce((a, c) => a + this.lipWeights[c], 0);
    const suppress = lipSum > 0.05 ? 0.68 : 1.0;
    const armLerp = 1 - Math.exp(-dt * 12);

    if (this.rig?.type === 'procedural') {
      const r = this.rig;
      const breathe = Math.sin(nowSec * 2.1) * 0.012;
      r.hips.position.y = r.restHipY + jumpY;
      r.spine.rotation.x = breathe + spinePitch;
      r.head.rotation.y = this.gaze.yaw * 2.2 + Math.sin(nowSec * 0.7) * 0.04;
      r.head.rotation.x = this.gaze.pitch * 2.0 + breathe * 0.8 + (this.balloonActive ? -0.25 * catchBlend : 0);

      // 腿部起跳/落地屈膝缓冲（双脚视觉贴合手办台，不穿入底座）
      r.leftLeg.upper.rotation.x = -kneeBend * 0.75;
      r.leftLeg.lower.rotation.x = kneeBend * 1.45;
      r.rightLeg.upper.rotation.x = -kneeBend * 0.75;
      r.rightLeg.lower.rotation.x = kneeBend * 1.45;

      const eyeY = Math.max(0.1, 1 - this.exprWeights.blink * 0.92 - this.exprWeights.happy * 0.22);
      r.leftEye.scale.set(1, eyeY, 1);
      r.rightEye.scale.set(1, eyeY, 1);

      const mouthOpen = 0.7 + this.lipWeights.aa * 2.6 + this.lipWeights.oh * 2.1 + this.exprWeights.surprised * suppress * 1.1;
      const mouthWide = 1 + this.exprWeights.happy * suppress * 0.45 - this.lipWeights.ou * 0.3;
      r.mouth.scale.set(mouthWide, mouthOpen, 1);

      // 正确旋转符号：左臂(+X)向外抬起为 +Z；右臂(-X)向外抬起为 -Z，完全避免穿入躯干！
      let tLUz = 0.16 + breathe * 2;
      let tRUz = -0.16 - breathe * 2;
      let tLUx = -0.05;
      let tRUx = -0.05;
      let tLLz = 0;
      let tRLz = 0;

      if (this.action === 'wave_right') {
        tRUz = -2.25;
        tRUx = -0.22; // 略微前伸，避免手肘/前臂蹭到头或头发
        tRLz = -0.25 + Math.sin(this.actionTime * 7.5) * 0.38;
      } else if (this.action === 'wave_left') {
        tLUz = 2.25;
        tLUx = -0.22;
        tLLz = 0.25 + Math.sin(this.actionTime * 7.5) * 0.38;
      } else if (this.action === 'raise_both') {
        tLUz = 2.55;
        tRUz = -2.55;
        tLUx = -0.2;
        tRUx = -0.2;
      }
      if (catchBlend > 0) {
        // 跳跃接气球优先覆盖右臂（-X 外侧高举至气球位置）
        tRUz = tRUz * (1 - catchBlend) + (-2.68) * catchBlend;
        tRUx = tRUx * (1 - catchBlend) + (-0.36) * catchBlend;
        tRLz = tRLz * (1 - catchBlend);
        // 左臂顺势微张保持平衡
        tLUz = tLUz * (1 - catchBlend) + 0.55 * catchBlend;
      }

      const b = this.armBlend;
      b.lUpperZ += (tLUz - b.lUpperZ) * armLerp;
      b.rUpperZ += (tRUz - b.rUpperZ) * armLerp;
      b.lUpperX += (tLUx - b.lUpperX) * armLerp;
      b.rUpperX += (tRUx - b.rUpperX) * armLerp;
      b.lLowerZ += (tLLz - b.lLowerZ) * armLerp;
      b.rLowerZ += (tRLz - b.rLowerZ) * armLerp;

      r.leftArm.upper.rotation.set(b.lUpperX, 0, b.lUpperZ);
      r.leftArm.lower.rotation.set(-0.22, 0, b.lLowerZ);
      r.rightArm.upper.rotation.set(b.rUpperX, 0, b.rUpperZ);
      r.rightArm.lower.rotation.set(-0.22, 0, b.rLowerZ);
    } else if (this.vrm) {
      const h = this.vrm.humanoid;
      const hips = h?.getNormalizedBoneNode('hips');
      if (hips) hips.position.y = this.rig.restHipY + jumpY;

      const spine = h?.getNormalizedBoneNode('spine');
      if (spine) spine.rotation.x = spinePitch;

      const lUpperLeg = h?.getNormalizedBoneNode('leftUpperLeg');
      const lLowerLeg = h?.getNormalizedBoneNode('leftLowerLeg');
      const rUpperLeg = h?.getNormalizedBoneNode('rightUpperLeg');
      const rLowerLeg = h?.getNormalizedBoneNode('rightLowerLeg');
      if (lUpperLeg) lUpperLeg.rotation.x = -kneeBend * 0.7;
      if (lLowerLeg) lLowerLeg.rotation.x = kneeBend * 1.4;
      if (rUpperLeg) rUpperLeg.rotation.x = -kneeBend * 0.7;
      if (rLowerLeg) rLowerLeg.rotation.x = kneeBend * 1.4;

      // VRM normalized T-pose：左臂沿 +X（-Z 放下、+Z 抬起）；右臂沿 -X（+Z 放下、-Z 抬起）
      const rArm = h?.getNormalizedBoneNode('rightUpperArm');
      const rLow = h?.getNormalizedBoneNode('rightLowerArm');
      const lArm = h?.getNormalizedBoneNode('leftUpperArm');
      const lLow = h?.getNormalizedBoneNode('leftLowerArm');
      let tLUz = -1.18;
      let tRUz = 1.18;
      let tLUx = 0.04;
      let tRUx = 0.04;
      let tLLz = 0;
      let tRLz = 0;

      if (this.action === 'wave_right') {
        tRUz = -0.35;
        tRUx = 0.22;
        tRLz = -0.35 + Math.sin(this.actionTime * 7.5) * 0.35;
      } else if (this.action === 'wave_left') {
        tLUz = 0.35;
        tLUx = 0.22;
        tLLz = 0.35 + Math.sin(this.actionTime * 7.5) * 0.35;
      } else if (this.action === 'raise_both') {
        tLUz = 0.85;
        tRUz = -0.85;
        tLUx = 0.2;
        tRUx = 0.2;
      }
      if (catchBlend > 0) {
        tRUz = tRUz * (1 - catchBlend) + (-1.05) * catchBlend;
        tRUx = tRUx * (1 - catchBlend) + 0.32 * catchBlend;
        tRLz = tRLz * (1 - catchBlend);
        tLUz = tLUz * (1 - catchBlend) + (-0.65) * catchBlend;
      }

      const b = this.armBlend;
      b.lUpperZ += (tLUz - b.lUpperZ) * armLerp;
      b.rUpperZ += (tRUz - b.rUpperZ) * armLerp;
      b.lUpperX += (tLUx - b.lUpperX) * armLerp;
      b.rUpperX += (tRUx - b.rUpperX) * armLerp;
      b.lLowerZ += (tLLz - b.lLowerZ) * armLerp;
      b.rLowerZ += (tRLz - b.rLowerZ) * armLerp;

      if (lArm) lArm.rotation.set(b.lUpperX, 0, b.lUpperZ);
      if (rArm) rArm.rotation.set(b.rUpperX, 0, b.rUpperZ);
      if (lLow) lLow.rotation.z = b.lLowerZ;
      if (rLow) rLow.rotation.z = b.rLowerZ;

      // 若存在后端 P1 sparse_frames，按 t_ms 做四元数 slerp 局部覆写 bone_mask 内骨骼
      if (this.sparseClip && catchBlend === 0) {
        this.sparseClip.elapsedMs += dt * 1000;
        const frames = this.sparseClip.patch.frames;
        const tMs = Math.min(this.sparseClip.elapsedMs, this.sparseClip.durationMs);
        let f0 = frames[0];
        let f1 = frames[frames.length - 1];
        for (let i = 0; i < frames.length - 1; i++) {
          if (tMs >= frames[i].t_ms && tMs <= frames[i + 1].t_ms) {
            f0 = frames[i];
            f1 = frames[i + 1];
            break;
          }
        }
        const span = Math.max(1, (f1.t_ms ?? 0) - (f0.t_ms ?? 0));
        const alpha = Math.max(0, Math.min(1, (tMs - (f0.t_ms ?? 0)) / span));
        const qa = new THREE.Quaternion();
        const qb = new THREE.Quaternion();
        const mask = Array.isArray(this.sparseClip.patch.bone_mask)
          ? this.sparseClip.patch.bone_mask
          : Object.keys(f0.rotations || {});
        for (const boneName of mask) {
          const r0 = f0.rotations?.[boneName];
          const r1 = f1.rotations?.[boneName] ?? r0;
          if (!r0) continue;
          const node = h?.getNormalizedBoneNode(boneName);
          if (!node?.quaternion) continue;
          qa.set(r0[0], r0[1], r0[2], r0[3]);
          qb.set(r1[0], r1[1], r1[2], r1[3]);
          node.quaternion.copy(qa).slerp(qb, alpha);
        }
        if (this.sparseClip.elapsedMs >= this.sparseClip.durationMs) {
          this.sparseClip = null;
        }
      }

      for (const eyeName of ['leftEye', 'rightEye']) {
        const eye = h?.getNormalizedBoneNode(eyeName);
        if (eye) {
          eye.rotation.y = this.gaze.yaw;
          eye.rotation.x = this.gaze.pitch;
        }
      }

      const em = this.vrm.expressionManager;
      if (em) {
        for (const k of ['neutral', 'happy', 'angry', 'sad', 'relaxed', 'surprised', 'blink']) {
          const val = MOUTH_AFFECTED.has(k) ? this.exprWeights[k] * suppress : this.exprWeights[k];
          try { em.setValue(k, val); } catch (_) {}
        }
        for (const k of LIP_CHANNELS) {
          try { em.setValue(k, this.lipWeights[k]); } catch (_) {}
        }
      }
      this.vrm.update(dt);
    }
  }

  #bindResizeAndDrop() {
    this._onResize = () => this.resize();
    window.addEventListener('resize', this._onResize);

    this.container.addEventListener('dragover', (e) => {
      e.preventDefault();
      this.container.classList.add('dragover');
    });
    this.container.addEventListener('dragleave', () => {
      this.container.classList.remove('dragover');
    });
    this.container.addEventListener('drop', async (e) => {
      e.preventDefault();
      this.container.classList.remove('dragover');
      const file = e.dataTransfer?.files?.[0];
      if (!file) return;
      const url = URL.createObjectURL(file);
      await this.loadVRM(url, file.name);
      URL.revokeObjectURL(url);
    });
  }

  resize() {
    const rect = this.container.getBoundingClientRect();
    const w = Math.max(300, Math.floor(rect.width));
    const h = Math.max(360, Math.floor(rect.height));
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.lastTime = performance.now();
    this.fpsTimer = this.lastTime;
    const loop = (now) => {
      if (!this.running) return;
      this.rafId = requestAnimationFrame(loop);
      const dt = Math.min(0.08, Math.max(0.001, (now - this.lastTime) / 1000));
      this.lastTime = now;

      this.#stepLipSync(dt);
      this.#stepExpressions(dt);
      this.#stepMotion(dt, now / 1000);
      this.controls.update();
      this.renderer.render(this.scene, this.camera);

      this.fpsFrames += 1;
      if (now - this.fpsTimer >= 600) {
        const fps = Math.round((this.fpsFrames * 1000) / (now - this.fpsTimer));
        if (this.fpsChip) this.fpsChip.textContent = `${fps} fps`;
        this.fpsFrames = 0;
        this.fpsTimer = now;
      }
    };
    this.rafId = requestAnimationFrame(loop);
  }

  stop() {
    this.running = false;
    this.stopSpeech();
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }
}
