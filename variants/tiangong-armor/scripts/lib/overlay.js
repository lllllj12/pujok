// SPDX-License-Identifier: CC-BY-NC-SA-4.0
/**
 * cordis.patch.yml 的条目级 upsert / remove（库 + CLI）。
 *
 * 为什么不用正则拼字符串：patch 文件是「用户自己的层」，同一份文件里除了本插件
 * 的条目，还有别的插件、别的 bundle 写进来的条目。旧安装器用 `-replace` 干这活，
 * 踩过两个真实的坑：
 *   1. 正则跨块匹配，把相邻条目一起吃掉；
 *   2. 看到 `- insert:` 就当成「这块是本插件的」，把同一个 insert 里的其它插件
 *      条目一起覆盖掉。
 * 所以这里做真正的块解析，并且区分两种条目：
 *
 *   顶层条目   `- id: xxx` + 后续缩进行
 *   容器子条目 `- insert:` / `- group:` 下面缩进 4 格的 `- id: xxx`
 *
 * 规则对象（spec 数组元素）：
 *   { id, text }                       按 id 写入；顶层或容器子条目都行，由 text 形状决定
 *   { id, text, keepIf: ['a: b'] }     现有块已含全部关键字就保留（尊重用户手工调参）
 *   { id, text, onlyIfAbsent: true }   已存在就绝不改动（用户人设别动）
 *   { id, requires: ['a: b'] }         删除时：现有块含全部关键字才删（别误删用户配置）
 *
 * CLI：
 *   node overlay.js <patchPath> <specPath> [--remove]
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const TOP_ENTRY = /^-(\s|$)/;
const TOP_ID = /^-\s+id:\s*([A-Za-z0-9_.@/-]+)\s*$/;
const CHILD_ID = /^\s+-\s+id:\s*([A-Za-z0-9_.@/-]+)\s*$/;
const CONTAINER = /^-\s+(insert|group)\s*:\s*$/;

/** 该行数组是不是容器块（`- insert:` / `- group:` 打头）。 */
function containerKey(lines) {
  if (!lines || lines.length === 0) return '';
  const match = CONTAINER.exec(lines[0]);
  return match ? match[1] : '';
}

/** 容器块的子条目缩进宽度；非容器返回 0。 */
function childIndent(lines) {
  if (!containerKey(lines)) return 0;
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() === '') continue;
    const match = /^(\s+)-\s/.exec(line);
    return match ? match[1].length : 0;
  }
  return 0;
}

/** 取一个块的身份：顶层 `- id:` 优先，其次块内第一个 `- id:`。 */
export function identify(lines) {
  for (const line of lines) {
    const top = TOP_ID.exec(line);
    if (top) return top[1];
  }
  for (const line of lines) {
    const child = CHILD_ID.exec(line);
    if (child) return child[1];
  }
  return null;
}

/** 容器块 -> { head: 容器起始行, children: [子条目行数组] }。 */
function splitChildren(lines, indent) {
  if (indent <= 0) return { head: lines.slice(), children: [] };
  const startRe = new RegExp(`^\\s{${indent}}-\\s`);
  const head = [];
  const children = [];
  let current = null;
  for (const line of lines) {
    if (startRe.test(line)) {
      current = [line];
      children.push(current);
    } else if (current) {
      current.push(line);
    } else {
      head.push(line);
    }
  }
  for (const child of children) {
    while (child.length > 1 && child[child.length - 1].trim() === '') child.pop();
  }
  while (head.length > 0 && head[head.length - 1].trim() === '') head.pop();
  return { head, children };
}

/** 整份文件 -> { head: 文件头行, blocks: [{ lines }] }。 */
export function splitEntries(text) {
  // BOM 会让第一行的 `- id:` 匹配不上（PowerShell 的 Set-Content / Out-File 默认带
  // BOM，用户手工改过的 patch 很容易中招），先剥掉。
  const lines = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n');
  const head = [];
  const blocks = [];
  let current = null;
  for (const line of lines) {
    if (TOP_ENTRY.test(line)) {
      current = [line];
      blocks.push({ lines: current });
    } else if (current) {
      current.push(line);
    } else {
      head.push(line);
    }
  }
  for (const block of blocks) {
    while (block.lines.length > 1 && block.lines[block.lines.length - 1].trim() === '') block.lines.pop();
  }
  while (head.length > 0 && head[head.length - 1].trim() === '') head.pop();
  return { head, blocks };
}

export function readPatch(path) {
  if (!existsSync(path)) return '';
  return readFileSync(path, 'utf8');
}

function joinFile(head, blocks) {
  const out = [];
  if (head.length > 0) out.push(head.join('\n'), '');
  if (blocks.length > 0) out.push(blocks.map((block) => block.lines.join('\n')).join('\n\n'));
  const body = out.join('\n').replace(/\n{3,}/g, '\n\n').replace(/\s+$/, '');
  return `${body || '[]'}\n`;
}

/** 把规则文本拆成「顶层行」或「容器 + 子条目」。 */
function parseRuleText(text) {
  const lines = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\s+$/, '').split('\n');
  const key = containerKey(lines);
  if (!key) return { kind: 'top', lines };
  const indent = childIndent(lines) || 4;
  const { children } = splitChildren(lines, indent);
  return { kind: 'child', key, children, indent };
}

const matchesRule = (rule, body) => {
  if (!Array.isArray(rule.keepIf) || rule.keepIf.length === 0) return false;
  return rule.keepIf.every((needle) => body.includes(needle));
};

/** upsert，返回新全文（不改盘）。 */
export function upsert(patchText, spec) {
  const isEmptyRoot = /^\s*(\[\s*\])?\s*$/.test(patchText.replace(/^\uFEFF/, ''));
  const { head, blocks } = splitEntries(isEmptyRoot ? '' : patchText);

  for (const rule of spec) {
    const parsed = parseRuleText(rule.text);

    if (parsed.kind === 'child') {
      // 容器类规则：只在子条目层面操作，同容器里的其它子条目原样保留。
      const wanted = parsed.children.length > 0 ? parsed.children : [parsed.lines];
      for (const child of wanted) {
        const childId = identify(child) || rule.id;
        let host = blocks.find((block) => containerKey(block.lines) === parsed.key);
        if (host) {
          const hostIndent = childIndent(host.lines) || parsed.indent;
          // 规则文本里的子条目可能缩进更深/更浅，搬进宿主容器时按宿主缩进重排，
          // 否则写回去就变成顶层条目（旧版就是这么把 insert 块写散的）。
          const rebase = (lines) => lines.map((line) => {
            if (line.trim() === '') return line;
            const lead = line.length - line.trimStart().length;
            const rel = Math.max(0, lead - parsed.indent);
            return `${' '.repeat(hostIndent + rel)}${line.trimStart()}`;
          });
          const { head: containerHead, children } = splitChildren(host.lines, hostIndent);
          const hit = children.findIndex((item) => identify(item) === childId);
          if (hit >= 0) {
            if (rule.onlyIfAbsent) continue;
            if (matchesRule(rule, children[hit].join('\n'))) continue;
            children[hit] = rebase(child);
            host.lines = [...containerHead, ...children.flat()];
            continue;
          }
          host.lines = [...containerHead, ...children.flat(), ...rebase(child)];
          continue;
        }
        // 还没有这种容器：新建一块。
        host = { lines: [`- ${parsed.key}:`, ...child] };
        blocks.push(host);
      }
      continue;
    }

    // 顶层规则：只跟顶层块比，容器里同 id 的子条目不参与（那是别的插件挂载）。
    let placed = false;
    for (const block of blocks) {
      if (childIndent(block.lines) > 0) continue;
      if (identify(block.lines) !== rule.id) continue;
      if (rule.onlyIfAbsent) { placed = true; break; }
      if (matchesRule(rule, block.lines.join('\n'))) { placed = true; break; }
      block.lines = parsed.lines;
      placed = true;
      break;
    }
    if (!placed) blocks.push({ lines: parsed.lines });
  }

  return joinFile(head, blocks);
}

/** remove，返回 { text, removed }（不改盘）。 */
export function remove(patchText, spec) {
  const { head, blocks } = splitEntries(patchText);
  let removed = 0;

  const hits = (rule, body) => {
    if (!Array.isArray(rule.requires) || rule.requires.length === 0) return true;
    return rule.requires.every((needle) => body.includes(needle));
  };

  for (const rule of spec) {
    const kept = [];
    for (const block of blocks) {
      const indent = childIndent(block.lines);
      if (indent > 0) {
        const { head: containerHead, children } = splitChildren(block.lines, indent);
        const survivors = children.filter((child) => {
          if (identify(child) !== rule.id) return true;
          if (!hits(rule, child.join('\n'))) return true;
          removed += 1;
          return false;
        });
        if (survivors.length === children.length) { kept.push(block); continue; }
        if (survivors.length === 0) continue; // 容器空了，整块丢掉
        block.lines = [...containerHead, ...survivors.flat()];
        kept.push(block);
        continue;
      }
      if (identify(block.lines) === rule.id && hits(rule, block.lines.join('\n'))) {
        removed += 1;
        continue;
      }
      kept.push(block);
    }
    blocks.length = 0;
    blocks.push(...kept);
  }

  return { text: joinFile(head, blocks), removed };
}

/** 直接改盘；内容没变就不写（避免无意义触碰文件）。 */
export function applyToFile(patchPath, spec, { mode = 'upsert' } = {}) {
  const original = readPatch(patchPath);
  const result = mode === 'remove' ? remove(original, spec) : { text: upsert(original, spec), removed: 0 };
  const changed = result.text !== original;
  if (changed) writeFileSync(patchPath, result.text, 'utf8');
  return { changed, removed: result.removed, text: result.text };
}

const invokedDirectly = process.argv[1]
  && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  const [patchPath, specPath, ...flags] = process.argv.slice(2);
  if (!patchPath || !specPath) {
    console.error('usage: node overlay.js <cordis.patch.yml> <spec.json> [--remove]');
    process.exit(2);
  }
  const spec = JSON.parse(readFileSync(specPath, 'utf8'));
  if (!Array.isArray(spec) || spec.length === 0) {
    console.error('overlay: spec 为空，什么都没做');
    process.exit(2);
  }
  const mode = flags.includes('--remove') ? 'remove' : 'upsert';
  const result = applyToFile(patchPath, spec, { mode });
  if (mode === 'remove') {
    console.log(`overlay: 移除 ${result.removed} 个条目 -> ${patchPath}`);
  } else {
    console.log(`overlay: 写入 ${spec.map((e) => e.id).join(', ')} -> ${patchPath}`);
  }
}
