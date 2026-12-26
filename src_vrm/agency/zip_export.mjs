/**
 * 零第三方依赖的最小标准 ZIP 打包器（STORE 无压缩模式 + 标准 CRC32）。
 * 用于导出演员自包含资产包（支持 Windows / macOS / Linux 原生解压）。
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** 构造标准 ZIP Buffer，entries: Array<{ name: string, data: Buffer }> */
export function buildZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const item of entries) {
    const nameBuf = Buffer.from(item.name.replace(/\\/g, '/'), 'utf8');
    const dataBuf = Buffer.isBuffer(item.data) ? item.data : Buffer.from(item.data);
    const crc = crc32(dataBuf);
    const size = dataBuf.length;

    // Local File Header (30 bytes + name)
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);      // version needed
    lfh.writeUInt16LE(0x0800, 6);  // UTF-8 filename flag
    lfh.writeUInt16LE(0, 8);       // method: STORE
    lfh.writeUInt16LE(0, 10);      // mod time
    lfh.writeUInt16LE(0x5421, 12); // mod date
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(size, 18);   // compressed size
    lfh.writeUInt32LE(size, 22);   // uncompressed size
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);      // extra length

    localParts.push(lfh, nameBuf, dataBuf);

    // Central Directory Header (46 bytes + name)
    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);      // version made by
    cdh.writeUInt16LE(20, 6);      // version needed
    cdh.writeUInt16LE(0x0800, 8);  // UTF-8 flag
    cdh.writeUInt16LE(0, 10);      // method: STORE
    cdh.writeUInt16LE(0, 12);
    cdh.writeUInt16LE(0x5421, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(size, 20);
    cdh.writeUInt32LE(size, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);      // extra len
    cdh.writeUInt16LE(0, 32);      // comment len
    cdh.writeUInt16LE(0, 34);      // disk start
    cdh.writeUInt16LE(0, 36);      // internal attrs
    cdh.writeUInt32LE(0, 38);      // external attrs
    cdh.writeUInt32LE(offset, 42); // relative offset of LFH

    centralParts.push(cdh, nameBuf);
    offset += lfh.length + nameBuf.length + size;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function collectFilesRecursive(dir, baseDir, out = []) {
  if (!existsSync(dir)) return out;
  const st = statSync(dir);
  if (st.isFile()) {
    out.push({ name: relative(baseDir, dir), data: readFileSync(dir) });
    return out;
  }
  for (const name of readdirSync(dir)) {
    collectFilesRecursive(join(dir, name), baseDir, out);
  }
  return out;
}

export const EXPORT_GROUPS = Object.freeze([
  { id: 'identity', label: '身份信息 (actor.json)', defaultChecked: true },
  { id: 'avatar', label: '头像 (avatar.*)', defaultChecked: true },
  { id: 'soul', label: '灵魂 (soul.md)', defaultChecked: true },
  { id: 'memory', label: '记忆 (memory.md)', defaultChecked: true },
  { id: 'vrm', label: 'VRM 模型 (avatar.vrm)', defaultChecked: true },
  { id: 'motion', label: '动作轨迹 (.bin / motion/)', defaultChecked: true },
  { id: 'decision', label: '决策权重 (MLP / decision/)', defaultChecked: true },
  { id: 'ik', label: 'IK 配置 (ik/profile.json)', defaultChecked: true },
  { id: 'parser', label: '意图别名词表 (parser/aliases.json)', defaultChecked: true },
  { id: 'chat_history', label: '聊天记录 (chat_history.json · 默认不导出)', defaultChecked: false },
]);

function groupPaths(entry, groupId) {
  const dir = entry.dir;
  const m = entry.manifest ?? {};
  switch (groupId) {
    case 'identity': return [join(dir, 'actor.json')];
    case 'avatar': return [join(dir, m.assets?.avatar ?? 'avatar.png')];
    case 'soul': return [join(dir, m.assets?.soul ?? 'soul.md')];
    case 'memory': return [join(dir, m.assets?.memory ?? 'memory.md')];
    case 'vrm': return [join(dir, m.assets?.vrm ?? 'avatar.vrm')];
    case 'motion': return [join(dir, 'motion')];
    case 'decision': return [join(dir, 'decision')];
    case 'ik': return [join(dir, 'ik')];
    case 'parser': return [join(dir, 'parser')];
    case 'chat_history': return [join(dir, 'chat_history.json')];
    default: return [];
  }
}

function calcSize(paths) {
  let bytes = 0;
  let files = 0;
  const walk = (p) => {
    if (!existsSync(p)) return;
    const st = statSync(p);
    if (st.isFile()) { bytes += st.size; files += 1; return; }
    for (const child of readdirSync(p)) walk(join(p, child));
  };
  for (const p of paths) walk(p);
  return { bytes, files };
}

/** 获取演员某版本的可导出分组清单（含存在性与大小） */
export function getActorExportManifest(entry) {
  return EXPORT_GROUPS.map((g) => {
    const info = calcSize(groupPaths(entry, g.id));
    return {
      ...g,
      available: info.files > 0,
      files: info.files,
      bytes: info.bytes,
    };
  });
}

/** 根据用户勾选的分组构建标准 ZIP Buffer */
export function buildActorExportZip(entry, includeGroups = []) {
  const selected = new Set(Array.isArray(includeGroups) ? includeGroups : []);
  const rootPrefix = `${entry.actor_id}-${entry.version}`;
  const files = [];

  for (const g of EXPORT_GROUPS) {
    if (!selected.has(g.id)) continue;
    for (const p of groupPaths(entry, g.id)) {
      const safeTarget = resolve(p);
      if (!safeTarget.startsWith(resolve(entry.dir))) continue;
      const collected = collectFilesRecursive(safeTarget, entry.dir);
      for (const f of collected) {
        files.push({ name: `${rootPrefix}/${f.name}`, data: f.data });
      }
    }
  }

  return {
    filename: `${rootPrefix}.zip`,
    buffer: buildZipBuffer(files),
    fileCount: files.length,
  };
}
