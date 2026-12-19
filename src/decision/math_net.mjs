/**
 * 第 4 层：动作决策层 — 轻量神经网络与确定性采样基础算子。
 */

export function mulberry32(seed = 13) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function relu(x) {
  return x > 0 ? x : 0;
}

export function softmax(logits) {
  let max = -Infinity;
  for (let i = 0; i < logits.length; i++) {
    if (logits[i] > max) max = logits[i];
  }
  const exps = new Float32Array(logits.length);
  let sum = 0;
  for (let i = 0; i < logits.length; i++) {
    const v = Math.exp(logits[i] - max);
    exps[i] = v;
    sum += v;
  }
  const inv = sum > 0 ? 1 / sum : 1 / logits.length;
  for (let i = 0; i < exps.length; i++) exps[i] *= inv;
  return exps;
}

export function argmax(arr) {
  let bestIdx = 0;
  let bestVal = -Infinity;
  for (let i = 0; i < arr.length; i++) {
    if (arr[i] > bestVal) {
      bestVal = arr[i];
      bestIdx = i;
    }
  }
  return bestIdx;
}

export function sampleCategorical(probs, rng = Math.random) {
  const r = rng();
  let acc = 0;
  for (let i = 0; i < probs.length; i++) {
    acc += probs[i];
    if (r <= acc) return i;
  }
  return probs.length - 1;
}

/** 通用单隐层 MLP 前向计算（W1: hidden x in, b1: hidden, W2: out x hidden, b2: out） */
export function forwardOneLayerMLP(input, layer) {
  const { inDim, hiddenDim, outDim, w1, b1, w2, b2 } = layer;
  const hidden = new Float32Array(hiddenDim);
  for (let h = 0; h < hiddenDim; h++) {
    let acc = b1[h] ?? 0;
    const rowOff = h * inDim;
    for (let i = 0; i < inDim; i++) {
      acc += w1[rowOff + i] * (input[i] ?? 0);
    }
    hidden[h] = relu(acc);
  }
  const out = new Float32Array(outDim);
  for (let o = 0; o < outDim; o++) {
    let acc = b2[o] ?? 0;
    const rowOff = o * hiddenDim;
    for (let h = 0; h < hiddenDim; h++) {
      acc += w2[rowOff + h] * hidden[h];
    }
    out[o] = acc;
  }
  return out;
}

/** 计算参数量 */
export function countMLPParams(inDim, hiddenDim, outDim) {
  return inDim * hiddenDim + hiddenDim + hiddenDim * outDim + outDim;
}

/** 生成确定性小型权重（未挂载训练权重文件时用于联调） */
export function createDeterministicMLP(inDim, hiddenDim, outDim, seed = 42, scale = 0.08) {
  const rng = mulberry32(seed);
  const randW = (n) => {
    const arr = new Float32Array(n);
    for (let i = 0; i < n; i++) arr[i] = (rng() * 2 - 1) * scale;
    return arr;
  };
  return {
    inDim,
    hiddenDim,
    outDim,
    paramCount: countMLPParams(inDim, hiddenDim, outDim),
    w1: randW(inDim * hiddenDim),
    b1: new Float32Array(hiddenDim),
    w2: randW(hiddenDim * outDim),
    b2: new Float32Array(outDim),
  };
}
