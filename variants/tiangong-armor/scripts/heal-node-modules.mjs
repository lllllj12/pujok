// SPDX-License-Identifier: CC-BY-NC-SA-4.0
/**
 * 修复 profile 的 node_modules 里「被 pnpm 掏空」的本地 file: 依赖。
 *
 * 为什么要这个：profile 里每个本地插件都是 `file:../../plugins/<name>`。pnpm 更新
 * 这类依赖的方式是「先删 node_modules/<name>，再放新的」—— 但 Harness 正在跑，
 * 主进程正握着 node_modules/<name> 里的文件，删到一半直接
 * `os error 32`。结果是：pnpm 退出码非 0，而 node_modules/<name> 已经变成**空目录**，
 * 重启后插件整个装不上（表现是这个插件的 provider / 投影直接消失）。
 *
 * 本脚本按结果修：对每个 file: 依赖，检查 node_modules/<name> 是否有内容；空的或
 * 不存在的就从 plugins 目录整份复制回来。幂等，正常的包不碰。
 *
 * 用法：
 *   node heal-node-modules.mjs --profile <profile 目录> [--check] [--quiet]
 * 退出码：0 = 修好了或无需修（--check 时表示「完好」）；1 = 有依赖修不回来；
 *         2 = --check 且发现有依赖需要修。
 */
import { existsSync, readdirSync, readFileSync, cpSync, statSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';

function parseArgs(argv) {
  const opts = { profile: '', quiet: false, check: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--profile') opts.profile = argv[++i] || '';
    else if (arg === '--quiet') opts.quiet = true;
    else if (arg === '--check') opts.check = true;
  }
  return opts;
}

/** 目录里有没有「真东西」（递归找一个文件就算有）。 */
function hasFiles(dir, depth = 0) {
  if (!existsSync(dir) || depth > 6) return false;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const entry of entries) {
    if (entry.isFile()) return true;
    if (entry.isDirectory() && hasFiles(join(dir, entry.name), depth + 1)) return true;
  }
  return false;
}

const opts = parseArgs(process.argv.slice(2));
const log = (line) => { if (!opts.quiet) console.log(line); };

if (!opts.profile) {
  console.error('heal-node-modules: 缺少 --profile <profile 目录>');
  process.exit(1);
}

const pkgPath = join(opts.profile, 'package.json');
if (!existsSync(pkgPath)) {
  log('heal-node-modules: 没有 package.json，跳过');
  process.exit(0);
}

const pkg = JSON.parse(readFileSync(pkgPath, 'utf8').replace(/^\uFEFF/, ''));
const deps = pkg.dependencies && typeof pkg.dependencies === 'object' ? pkg.dependencies : {};
const nmDir = join(opts.profile, 'node_modules');

let failed = 0;
let healed = 0;
let broken = 0;

for (const [name, spec] of Object.entries(deps)) {
  if (typeof spec !== 'string' || !spec.startsWith('file:')) continue;
  // file: 后面可能是绝对路径（D:/x.tgz）也可能是相对路径（../../plugins/x）；
  // 绝对路径直接 join 会拼成四不像，导致「源目录不存在」把它静默跳过。
  const raw = spec.slice('file:'.length).replace(/\\/g, '/');
  const target = isAbsolute(raw) || /^[A-Za-z]:\//.test(raw) ? raw : join(opts.profile, raw);
  if (!existsSync(target)) {
    log(`heal-node-modules: [skip] ${name} 的源目录不存在：${target}`);
    continue;
  }
  const installed = join(nmDir, name);
  if (hasFiles(installed)) continue;

  // 源是 .tgz 压缩包（而不是解好的目录）时没法直接 cpSync，交给
  // install-bridge-plugin.mjs 处理，这里不碰。
  try {
    if (statSync(target).isFile()) {
      log(`heal-node-modules: [skip] ${name} 的源是压缩包，交给 install-bridge-plugin.mjs`);
      continue;
    }
  } catch {
    log(`heal-node-modules: [skip] ${name} 的源无法访问：${target}`);
    continue;
  }

  if (opts.check) {
    log(`heal-node-modules: [todo] ${name} 的 node_modules 副本是空的（pnpm 失败留下的）`);
    broken += 1;
    continue;
  }

  try {
    cpSync(target, installed, { recursive: true, force: true });
    if (hasFiles(installed)) {
      log(`heal-node-modules: [fix] ${name} 的 node_modules 副本已被 pnpm 掏空，已从 plugins 恢复`);
      healed += 1;
    } else {
      log(`heal-node-modules: [fail] ${name} 恢复后仍然为空`);
      failed += 1;
    }
  } catch (error) {
    log(`heal-node-modules: [fail] ${name} 恢复失败（${error.message}），请退出 Harness 后重跑安装器`);
    failed += 1;
  }
}

if (opts.check) {
  if (broken === 0) log('heal-node-modules: node_modules 完好');
  process.exit(broken > 0 ? 2 : 0);
}

if (healed === 0 && failed === 0) log('heal-node-modules: node_modules 完好，无需修复');
process.exit(failed > 0 ? 1 : 0);
