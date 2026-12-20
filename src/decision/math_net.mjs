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

export function cloneMLP(layer) {
  return {
    inDim: layer.inDim,
    hiddenDim: layer.hiddenDim,
    outDim: layer.outDim,
    paramCount: layer.paramCount ?? countMLPParams(layer.inDim, layer.hiddenDim, layer.outDim),
    w1: Float32Array.from(layer.w1),
    b1: Float32Array.from(layer.b1),
    w2: Float32Array.from(layer.w2),
    b2: Float32Array.from(layer.b2),
  };
}

export function serializeMLP(layer) {
  return {
    inDim: layer.inDim,
    hiddenDim: layer.hiddenDim,
    outDim: layer.outDim,
    paramCount: layer.paramCount ?? countMLPParams(layer.inDim, layer.hiddenDim, layer.outDim),
    w1: Array.from(layer.w1),
    b1: Array.from(layer.b1),
    w2: Array.from(layer.w2),
    b2: Array.from(layer.b2),
  };
}

export function deserializeMLP(raw) {
  const inDim = raw.inDim;
  const hiddenDim = raw.hiddenDim;
  const outDim = raw.outDim;
  const expected = countMLPParams(inDim, hiddenDim, outDim);
  const layer = {
    inDim,
    hiddenDim,
    outDim,
    paramCount: expected,
    w1: Float32Array.from(raw.w1 ?? []),
    b1: Float32Array.from(raw.b1 ?? []),
    w2: Float32Array.from(raw.w2 ?? []),
    b2: Float32Array.from(raw.b2 ?? []),
  };
  if (
    layer.w1.length !== inDim * hiddenDim ||
    layer.b1.length !== hiddenDim ||
    layer.w2.length !== hiddenDim * outDim ||
    layer.b2.length !== outDim
  ) {
    throw new Error(`MLP weight shape mismatch: expected ${expected} params`);
  }
  return layer;
}

/** 带中间激活的前向，供反向传播使用 */
export function forwardOneLayerMLPCached(input, layer) {
  const { inDim, hiddenDim, outDim, w1, b1, w2, b2 } = layer;
  const hiddenPre = new Float32Array(hiddenDim);
  const hidden = new Float32Array(hiddenDim);
  for (let h = 0; h < hiddenDim; h++) {
    let acc = b1[h] ?? 0;
    const rowOff = h * inDim;
    for (let i = 0; i < inDim; i++) acc += w1[rowOff + i] * (input[i] ?? 0);
    hiddenPre[h] = acc;
    hidden[h] = relu(acc);
  }
  const logits = new Float32Array(outDim);
  for (let o = 0; o < outDim; o++) {
    let acc = b2[o] ?? 0;
    const rowOff = o * hiddenDim;
    for (let h = 0; h < hiddenDim; h++) acc += w2[rowOff + h] * hidden[h];
    logits[o] = acc;
  }
  return { hiddenPre, hidden, logits, probs: softmax(logits) };
}

function zeroMLPGrad(layer) {
  return {
    w1: new Float32Array(layer.w1.length),
    b1: new Float32Array(layer.b1.length),
    w2: new Float32Array(layer.w2.length),
    b2: new Float32Array(layer.b2.length),
  };
}

function accumulateCrossEntropyGrad(input, layer, cache, target, grad, scale = 1) {
  const { inDim, hiddenDim, outDim, w2 } = layer;
  const dLogits = new Float32Array(outDim);
  for (let o = 0; o < outDim; o++) {
    dLogits[o] = (cache.probs[o] - (o === target ? 1 : 0)) * scale;
  }
  const dHidden = new Float32Array(hiddenDim);
  for (let o = 0; o < outDim; o++) {
    grad.b2[o] += dLogits[o];
    const rowOff = o * hiddenDim;
    for (let h = 0; h < hiddenDim; h++) {
      grad.w2[rowOff + h] += dLogits[o] * cache.hidden[h];
      dHidden[h] += dLogits[o] * w2[rowOff + h];
    }
  }
  for (let h = 0; h < hiddenDim; h++) {
    const dPre = cache.hiddenPre[h] > 0 ? dHidden[h] : 0;
    grad.b1[h] += dPre;
    const rowOff = h * inDim;
    for (let i = 0; i < inDim; i++) grad.w1[rowOff + i] += dPre * (input[i] ?? 0);
  }
}

function applyAdam(param, grad, m, v, step, lr, beta1 = 0.9, beta2 = 0.999, eps = 1e-8, weightDecay = 1e-4) {
  const bc1 = 1 - beta1 ** step;
  const bc2 = 1 - beta2 ** step;
  for (let i = 0; i < param.length; i++) {
    const g = grad[i] + weightDecay * param[i];
    m[i] = beta1 * m[i] + (1 - beta1) * g;
    v[i] = beta2 * v[i] + (1 - beta2) * g * g;
    param[i] -= lr * (m[i] / bc1) / (Math.sqrt(v[i] / bc2) + eps);
  }
}

export function classificationMetrics(layer, rows) {
  let top1 = 0;
  let top3 = 0;
  let nll = 0;
  for (const row of rows) {
    const { probs } = forwardOneLayerMLPCached(row.x, layer);
    const ranked = Array.from(probs.keys()).sort((a, b) => probs[b] - probs[a]);
    if (ranked[0] === row.y) top1 += 1;
    if (ranked.slice(0, 3).includes(row.y)) top3 += 1;
    nll += -Math.log(Math.max(1e-9, probs[row.y] ?? 0));
  }
  const n = Math.max(1, rows.length);
  const ce = nll / n;
  return {
    count: rows.length,
    top1: Number((top1 / n).toFixed(4)),
    top3: Number((top3 / n).toFixed(4)),
    crossEntropy: Number(ce.toFixed(4)),
    perplexity: Number(Math.exp(ce).toFixed(4)),
  };
}

/** 单隐层分类 MLP 的 Adam 训练，按验证集交叉熵保留最优权重 */
export function trainClassifierMLP(layer, trainRows, valRows, {
  epochs = 40,
  batchSize = 16,
  lr = 0.003,
  seed = 13,
  patience = 8,
} = {}) {
  const rng = mulberry32(seed);
  const net = cloneMLP(layer);
  const m = zeroMLPGrad(net);
  const v = zeroMLPGrad(net);
  let best = cloneMLP(net);
  let bestVal = classificationMetrics(net, valRows).crossEntropy;
  const initialVal = bestVal;
  let stale = 0;
  let step = 0;
  let lastEpoch = 0;

  for (let epoch = 1; epoch <= epochs; epoch++) {
    lastEpoch = epoch;
    const order = trainRows.map((_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    for (let start = 0; start < order.length; start += batchSize) {
      const batch = order.slice(start, start + batchSize);
      const grad = zeroMLPGrad(net);
      const scale = 1 / Math.max(1, batch.length);
      for (const idx of batch) {
        const row = trainRows[idx];
        const cache = forwardOneLayerMLPCached(row.x, net);
        accumulateCrossEntropyGrad(row.x, net, cache, row.y, grad, scale);
      }
      step += 1;
      applyAdam(net.w1, grad.w1, m.w1, v.w1, step, lr);
      applyAdam(net.b1, grad.b1, m.b1, v.b1, step, lr);
      applyAdam(net.w2, grad.w2, m.w2, v.w2, step, lr);
      applyAdam(net.b2, grad.b2, m.b2, v.b2, step, lr);
    }
    const valCe = classificationMetrics(net, valRows).crossEntropy;
    if (valCe + 1e-4 < bestVal) {
      bestVal = valCe;
      best = cloneMLP(net);
      stale = 0;
    } else {
      stale += 1;
      if (stale >= patience && epoch >= 8) break;
    }
  }

  return {
    weights: best,
    epochs: lastEpoch,
    initialValidationCrossEntropy: initialVal,
    train: classificationMetrics(best, trainRows),
    validation: classificationMetrics(best, valRows),
  };
}

/** 列主元高斯消元，求解 Ax=b */
export function solveLinearSystem(matrix, rhs) {
  const n = rhs.length;
  const a = matrix.map((row, i) => [...row, rhs[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(a[r][col]) > Math.abs(a[pivot][col])) pivot = r;
    }
    if (Math.abs(a[pivot][col]) < 1e-12) return null;
    if (pivot !== col) {
      const tmp = a[col];
      a[col] = a[pivot];
      a[pivot] = tmp;
    }
    const diag = a[col][col];
    for (let c = col; c <= n; c++) a[col][c] /= diag;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = a[r][col];
      for (let c = col; c <= n; c++) a[r][c] -= factor * a[col][c];
    }
  }
  return a.map((row) => row[n]);
}

/** 多输出岭回归：X [n, d]，Y [n, k]，返回 W [k, d]（含特征，不含单独偏置列时由调用方把 bias 拼进 X） */
export function fitRidgeRegression(features, targets, ridge = 1e-2) {
  const n = features.length;
  const d = features[0].length;
  const k = targets[0].length;
  const xtx = Array.from({ length: d }, () => Array(d).fill(0));
  const xty = Array.from({ length: k }, () => Array(d).fill(0));
  for (let i = 0; i < n; i++) {
    const x = features[i];
    const y = targets[i];
    for (let a = 0; a < d; a++) {
      for (let b = 0; b < d; b++) xtx[a][b] += x[a] * x[b];
      for (let o = 0; o < k; o++) xty[o][a] += x[a] * y[o];
    }
  }
  for (let i = 0; i < d; i++) xtx[i][i] += ridge;
  const weights = [];
  for (let o = 0; o < k; o++) {
    const solved = solveLinearSystem(xtx, xty[o]);
    weights.push(solved ?? Array(d).fill(0));
  }
  return weights;
}

export function ridgePredict(weights, x) {
  return weights.map((row) => {
    let acc = 0;
    for (let i = 0; i < row.length; i++) acc += row[i] * (x[i] ?? 0);
    return acc;
  });
}

export function mse(pred, truth) {
  const n = Math.min(pred.length, truth.length);
  if (n === 0) return 0;
  let acc = 0;
  for (let i = 0; i < n; i++) acc += (pred[i] - truth[i]) ** 2;
  return acc / n;
}
