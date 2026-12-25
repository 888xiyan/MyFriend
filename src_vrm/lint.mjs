/**
 * 零依赖语法检查：对 src/ 与 test/ 下全部 .mjs 执行 node --check。
 */

import { readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

function collect(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const st = statSync(path);
    if (st.isDirectory()) collect(path, out);
    else if (name.endsWith('.mjs')) out.push(path);
  }
  return out;
}

const files = [...collect(resolve(ROOT, 'src_vrm')), ...collect(resolve(ROOT, 'test'))];
let failed = 0;
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (result.status !== 0) {
    failed += 1;
    process.stderr.write(result.stderr || `${file} failed syntax check\n`);
  }
}

if (failed > 0) {
  console.error(`LINT_FAILED ${failed}/${files.length}`);
  process.exit(1);
}
console.log(`LINT_OK ${files.length} files`);
