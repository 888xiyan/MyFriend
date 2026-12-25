/**
 * 第 6 层：姿态混合与求解层 — 四元数、旋转矢量、slerp 与局部切空间 exp/log。
 * 约定：四元数格式为 [x, y, z, w]，单位四元数。
 */

export const QUAT_IDENTITY = Object.freeze([0, 0, 0, 1]);

export function quatNormalize(q) {
  const x = q[0], y = q[1], z = q[2], w = q[3];
  const len = Math.hypot(x, y, z, w);
  if (len < 1e-12) return [0, 0, 0, 1];
  const inv = 1 / len;
  return [x * inv, y * inv, z * inv, w * inv];
}

export function quatConj(q) {
  return [-q[0], -q[1], -q[2], q[3]];
}

export function quatDot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
}

export function quatMul(a, b) {
  const ax = a[0], ay = a[1], az = a[2], aw = a[3];
  const bx = b[0], by = b[1], bz = b[2], bw = b[3];
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

/** 轴角 / 旋转矢量（rad）转单位四元数 */
export function rotVecToQuat(v) {
  const vx = v[0], vy = v[1], vz = v[2];
  const theta = Math.hypot(vx, vy, vz);
  if (theta < 1e-8) {
    return quatNormalize([vx * 0.5, vy * 0.5, vz * 0.5, 1]);
  }
  const half = theta * 0.5;
  const s = Math.sin(half) / theta;
  return [vx * s, vy * s, vz * s, Math.cos(half)];
}

/** 单位四元数转旋转矢量（切空间 log 映射），保证走最短弧 */
export function quatToRotVec(q) {
  let x = q[0], y = q[1], z = q[2], w = q[3];
  if (w < 0) {
    x = -x; y = -y; z = -z; w = -w;
  }
  const sinHalf = Math.hypot(x, y, z);
  if (sinHalf < 1e-8) {
    return [2 * x, 2 * y, 2 * z];
  }
  const angle = 2 * Math.atan2(sinHalf, Math.min(1, w));
  const scale = angle / sinHalf;
  return [x * scale, y * scale, z * scale];
}

/** 两单位四元数之间的最小测地线角距（弧度） */
export function quatAngle(a, b) {
  const d = Math.min(1, Math.abs(quatDot(a, b)));
  return 2 * Math.acos(d);
}

/** 最短弧球面线性插值（slerp） */
export function quatSlerp(a, b, t) {
  const u = Math.max(0, Math.min(1, t));
  let bx = b[0], by = b[1], bz = b[2], bw = b[3];
  let dot = quatDot(a, b);
  if (dot < 0) {
    dot = -dot;
    bx = -bx; by = -by; bz = -bz; bw = -bw;
  }
  if (dot > 0.9995) {
    return quatNormalize([
      a[0] + (bx - a[0]) * u,
      a[1] + (by - a[1]) * u,
      a[2] + (bz - a[2]) * u,
      a[3] + (bw - a[3]) * u,
    ]);
  }
  const theta0 = Math.acos(Math.min(1, dot));
  const sin0 = Math.sin(theta0);
  const s0 = Math.sin((1 - u) * theta0) / sin0;
  const s1 = Math.sin(u * theta0) / sin0;
  return [
    a[0] * s0 + bx * s1,
    a[1] * s0 + by * s1,
    a[2] * s0 + bz * s1,
    a[3] * s0 + bw * s1,
  ];
}

/** 局部切空间误差：target 相对于 base 的旋转矢量 log(base^-1 * target) */
export function quatLogDiff(base, target) {
  return quatToRotVec(quatMul(quatConj(base), target));
}

/** 在 base 上叠加切空间增量 exp(delta) */
export function quatApplyRotVec(base, deltaVec) {
  return quatNormalize(quatMul(base, rotVecToQuat(deltaVec)));
}
