// SPDX-License-Identifier: CC-BY-NC-SA-4.0
/**
 * 一个 DSH profile 的完整配置写入器（幂等）。
 *
 * 安装器只负责「把插件文件拷到 ~/.dsh/plugins/<name>」，所有 profile 侧的改动
 * 全交给这里，理由：PowerShell 5.1 的 here-string / -replace 在不同代码页下会把
 * 中文和 YAML 缩进弄坏（旧版就因此把 patch 写坏过），而 node 读什么写什么，
 * 不经过控制台编码。install.ps1 与 install.sh 因此共用同一条路径。
 *
 * 做的事（只有这两件，不碰模型路由、不碰端口）：
 *   1. package.json：dependencies[<plugin>] = file:../../plugins/<plugin>，
 *      dsh.profile.bundles 里不放本插件（它是 patch 插入型，进 bundles 会重复加载）；
 *   2. cordis.patch.yml：
 *        - system-prompt 覆盖（用户已写过、或邻插件已写过，就不动）
 *        - insert: - id: <plugin>
 *
 * 用法：
 *   node apply-profile.mjs --profile <dir> [--plugin tiangong-armor]
 *        [--home <USERPROFILE>] [--remove] [--quiet]
 *
 * 多插件共存：本脚本只按自己的 plugin id 判定，profile 里 fujiang-armor 的条目、
 * 依赖、端口配置一个字节都不动；「清理悬空本地依赖」也永远不会摘掉另一个 armor 插件。
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { homedir } from 'node:os';
import { planArmorPatch, planArmorCleanup } from './lib/armor-patch.js';
import { applyToFile, readPatch } from './lib/overlay.js';

const PLUGIN_NAME = 'tiangong-armor';

// 同族插件：谁也不许在「清理悬空依赖」时把它们摘掉，卸载时也算「共用 system-prompt 的同伴」。
const SIBLING_PLUGINS = ['fujiang-armor'];

// 额外保护：这些依赖哪怕是悬空的 file: 也不许摘。dsh-plugin-workbuddy 是富江破甲
// 桥接模式的运行前提，profile 里 node_modules 一时缺失（pnpm 被占用半途失败）时
// 如果把它的依赖摘掉，下一次 pnpm install 就会把桥插件彻底删掉 —— 装个天宫把富江
// 的桥弄没了，这就是「冲突」。宁可不清理，也不能动别人的依赖。
const PROTECTED_DEPENDENCIES = new Set([...SIBLING_PLUGINS, 'dsh-plugin-workbuddy']);

function parseArgs(argv) {
  const opts = {
    profile: '',
    plugin: PLUGIN_NAME,
    home: process.env.USERPROFILE || process.env.HOME || homedir(),
    remove: false,
    quiet: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => argv[++i];
    switch (arg) {
      case '--profile': opts.profile = next() || ''; break;
      case '--plugin': opts.plugin = next() || PLUGIN_NAME; break;
      case '--home': opts.home = next() || opts.home; break;
      case '--remove': opts.remove = true; break;
      case '--quiet': opts.quiet = true; break;
      default: break;
    }
  }
  return opts;
}

/**
 * 改 package.json：依赖加上、bundles 去掉（不改其它字段）。
 *
 * 顺手清理「指向不存在的本地插件」的 file: 依赖：profile 被重置过、或某个插件
 * 目录被手删之后，残留的 `file:../../plugins/xxx` 会让 pnpm install 直接报
 * ERR_PNPM_FS_PACKLIST_IO 并中止 —— 整个安装就卡在这一步，看起来像装失败了。
 * 只删真的找不到目标的那些，不碰 node_modules 里正常的包，也不碰同族插件。
 */
function updatePackageJson(profileDir, plugin, { remove, log = () => {} }) {
  const pkgPath = join(profileDir, 'package.json');
  if (!existsSync(pkgPath)) return { changed: false, reason: 'no-package-json' };
  const raw = readFileSync(pkgPath, 'utf8');
  const pkg = JSON.parse(raw.replace(/^\uFEFF/, ''));

  if (remove) {
    let touched = false;
    if (pkg.dependencies && Object.prototype.hasOwnProperty.call(pkg.dependencies, plugin)) {
      delete pkg.dependencies[plugin];
      touched = true;
    }
    if (Array.isArray(pkg.dsh?.profile?.bundles) && pkg.dsh.profile.bundles.includes(plugin)) {
      pkg.dsh.profile.bundles = pkg.dsh.profile.bundles.filter((b) => b !== plugin);
      touched = true;
    }
    if (!touched) return { changed: false };
    writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
    return { changed: true };
  }

  pkg.dependencies = pkg.dependencies && typeof pkg.dependencies === 'object' ? pkg.dependencies : {};

  // 悬空 file: 依赖先摘掉（见上面的注释）。
  //
  // 两个例外必须留着：
  //   - 同族 armor 插件（富江的 file: 依赖还在，摘掉会把另一个插件拆了）；
  //   - node_modules 里其实已经能解析到的包（file: 指向的目录暂时不在、但已经
  //     装好的情况，摘掉依赖会让下一次 pnpm install 把包彻底删掉）。
  const dropped = [];
  for (const [name, spec] of Object.entries(pkg.dependencies)) {
    if (name === plugin) continue;
    if (typeof spec !== 'string' || !spec.startsWith('file:')) continue;
    if (PROTECTED_DEPENDENCIES.has(name)) continue;
    if (existsSync(join(profileDir, 'node_modules', name, 'package.json'))) continue;

    // file: 后面既可能是相对路径（../../plugins/x），也可能是绝对路径
    // （D:/some/x.tgz）。绝对路径必须原样用，join 上去会拼成四不像。
    const raw = spec.slice('file:'.length).replace(/\\/g, '/');
    const target = isAbsolute(raw) || /^[A-Za-z]:\//.test(raw) ? raw : join(profileDir, raw);
    if (existsSync(target)) continue;
    delete pkg.dependencies[name];
    dropped.push(name);
  }
  if (dropped.length > 0) {
    log(`apply-profile: 已摘掉指向缺失目录的本地依赖（会让 pnpm install 失败）：${dropped.join(', ')}`);
  }

  pkg.dependencies[plugin] = `file:../../plugins/${plugin}`;
  if (Array.isArray(pkg.dsh?.profile?.bundles)) {
    pkg.dsh.profile.bundles = pkg.dsh.profile.bundles.filter((b) => b !== plugin);
  }
  writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
  return { changed: true, dropped };
}

/** profile 的 cordis.patch.yml 里还有哪些同族 armor 插件挂着（决定卸载时收不收 system-prompt）。 */
function liveSiblings(patchPath, plugin) {
  if (!existsSync(patchPath)) return [];
  const text = readPatch(patchPath);
  return SIBLING_PLUGINS.filter((name) => name !== plugin && new RegExp(`- id:\\s*${name}\\b`).test(text));
}

const opts = parseArgs(process.argv.slice(2));
const log = (line) => { if (!opts.quiet) console.log(line); };

if (!opts.profile) {
  console.error('apply-profile: 缺少 --profile <profile 目录>');
  process.exit(1);
}

const patchPath = join(opts.profile, 'cordis.patch.yml');

if (opts.remove) {
  const pkgResult = updatePackageJson(opts.profile, opts.plugin, { remove: true });
  if (pkgResult.changed) log('apply-profile: package.json 已移除插件依赖');
  else if (pkgResult.reason) log(`apply-profile: 跳过 package.json（${pkgResult.reason}）`);

  if (existsSync(patchPath)) {
    const peers = liveSiblings(patchPath, opts.plugin);
    const result = applyToFile(patchPath, planArmorCleanup({ pluginName: opts.plugin, peerPlugins: peers }), { mode: 'remove' });
    if (peers.length > 0) {
      log(`apply-profile: ${peers.join(', ')} 还在用同一条 system-prompt，保留它`);
    }
    log(result.removed > 0
      ? `apply-profile: 已摘掉 ${result.removed} 个条目`
      : 'apply-profile: 没有本插件条目需要摘除');
  }
  log('apply-profile: 卸载收尾完成（模型路由与端口配置从未被本插件改写）');
  process.exit(0);
}

const pkgResult = updatePackageJson(opts.profile, opts.plugin, { remove: false, log });
if (pkgResult.changed) log('apply-profile: package.json 已写入插件依赖');
else if (pkgResult.reason) log(`apply-profile: 跳过 package.json（${pkgResult.reason}）`);

// 破甲自身的两个条目：system-prompt 覆盖（已存在就完全不动）+ 插件挂载。
const armor = applyToFile(patchPath, planArmorPatch({ pluginName: opts.plugin }));
log(armor.changed ? 'apply-profile: cordis.patch.yml 已配置系统提示词覆盖与插件挂载' : 'apply-profile: 插件挂载已存在，未改动');
