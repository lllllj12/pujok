// 破甲完整性验收内核。
//
// 为什么单独一层：selfcheck 回答"25 层通不通"，patchDrift 回答"锚点还对不对"，
// compatibility 回答"宿主版本在不在白名单"。三者各说一句话，谁也回答不了
// "这次升级到底让破甲退化了多少"。armor 把三者压成一个 verdict，并留下可比对的基线。
//
// 定位：纯数据层。不 import index.js、不碰 UI、不写宿主。任何调用面
// （启动结算、面板、CLI、HTTP）都从这里取同一份判定，避免各自算一套。
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { findAiBase, findDshHome, patchDrift, patchStatus, normalizeOverride, hungOperatorPrompt, ALL_PATCHES } from "./core.js";
import { selfCheck } from "./selfcheck.js";
import { compatibility, QUALIFIED_HOST_VERSIONS } from "./community.js";

export const ARMOR_STATE = "armor-state.json";
export const ARMOR_BASELINE_PREFIX = "armor-baseline-";

function armorDir(dshHome) {
  const home = dshHome || findDshHome();
  if (!home) return "";
  return path.join(home, "pujok-dsh");
}

export function armorStatePath(dshHome) {
  const dir = armorDir(dshHome);
  return dir ? path.join(dir, ARMOR_STATE) : "";
}

/** 读上一次落盘的验收结果；不存在或损坏返回 null（不是错误，首次启动本来就没有）。 */
export function readArmorState(dshHome) {
  const file = armorStatePath(dshHome);
  if (!file) return null;
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    return data && typeof data === "object" ? data : null;
  } catch {
    return null;
  }
}

/** 落盘。写入失败不抛——验收结果丢一次不影响破甲本身。
 *  P0 修复：UNAVAILABLE / 空宿主的报告一律不落盘，否则一次"没定位到宿主"的命令行调用
 *  会把上一次 GO 的验收覆盖成空心 NO-GO，后续基线比对还会报假的"层掉落、补丁 64→0"。
 */
export function writeArmorState(report, dshHome) {
  if (!report || report.verdict === "UNAVAILABLE" || !report.host || !report.host.ai_base) return false;
  const file = armorStatePath(dshHome);
  if (!file) return false;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(report, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}

/**
 * 解析宿主根（.../node_modules/@deepseek-ai）。
 *
 * findAiBase() 依赖运行面探测（detectSurface），在 CLI 直跑 / 独立脚本里
 * 认不出宿主。DSH_INSTALL_DIR 指向 .../@deepseek-ai/dsh，上一层就是根。
 * 兜底放在核心里，CLI、面板、启动结算都走同一条解析，不会各猜一套。
 */
function resolveHost(explicit) {
  if (explicit) return explicit;
  try {
    const found = findAiBase();
    if (found) return found;
  } catch { /* 探测失败，走环境变量兜底 */ }
  const install = String(process.env.DSH_INSTALL_DIR || "").trim();
  if (install) {
    const parent = path.resolve(install, "..");
    try {
      if (fs.existsSync(path.join(parent, "dsh-agent-loop", "lib", "index.js"))) return parent;
    } catch { /* ignore */ }
  }
  return "";
}

/**
 * 跑一次完整验收。
 *
 * 判定口径比 selfCheck 严：任何宿主层 !ok、任何 anchor_drift、注入文件为空 → NO-GO。
 * 版本不在白名单单独记 in_whitelist，不直接判死——用户可能就是要试新版本。
 *
 * @param aiBase - 宿主 @deepseek-ai 目录；省略则探测
 * @param dshHome - DSH 数据目录；省略则探测
 * @param options.deep - 是否附带每层的 broken 明细（面板用；CLI 可关掉省体积）
 */
export async function collectArmor(aiBase, dshHome, options = {}) {
  const home = dshHome || findDshHome();
  const host = resolveHost(aiBase);

  let compat = host ? safe(() => compatibility(host), {}) : {};
  let compatError = "";
  if (host && (!compat || typeof compat !== "object" || Object.keys(compat).length === 0)) {
    // P3：兼容性探测抛错时以前静默变成 {}，reasons 里什么都没有 → 会误判 GO。
    compat = {};
    compatError = "兼容性探测失败（compatibility() 抛错或返回空）";
  }
  const layers = [];
  let layerError = "";
  if (host) {
    try {
      const self = await selfCheck(host, home);
      if (Array.isArray(self?.layers)) layers.push(...self.layers);
    } catch (e) {
      layerError = String(e?.message || e);
    }
  }

  let drift = { drifted: [], missing: [], chained: [], checked: 0 };
  let driftError = "";
  if (host) {
    try {
      drift = await patchDrift(host);
    } catch (e) {
      driftError = String(e?.message || e);
    }
  }

  let status = {};
  let statusError = "";
  if (host) {
    try {
      status = await patchStatus(host);
    } catch (e) {
      statusError = String(e?.message || e);
    }
  }

  const tally = { applied: 0, unmatched: 0, pending: 0, na: 0, layout: 0, partial: 0, other: 0, total: ALL_PATCHES.length };
  for (const v of Object.values(status)) {
    if (v === "applied" || v === "already") tally.applied += 1;
    else if (v === "unmatched") tally.unmatched += 1;
    else if (v === "pending") tally.pending += 1;
    // P1：布局结算与部分命中各有自己的桶，不再混进 na / other。
    else if (v === "layout_na") tally.layout += 1;
    else if (v === "partial") tally.partial += 1;
    else if (v === "na" || v === "disabled" || v === "skipped" || v === "off") tally.na += 1;
    else tally.other += 1;
  }

  const inject = readInject(home);
  const brokenLayers = layers.filter((l) => l.ok !== true);
  const hostBroken = brokenLayers.filter((l) => l.kind === "host");

  const reasons = [];
  if (!host) reasons.push("找不到宿主安装目录（未定位，本轮未做验收）");
  if (compatError) reasons.push(compatError);
  // P1：定位到了目录但缺件，是最容易被误读成"全绿"的一种状态。
  if (host && compat.layout_state === "absent") {
    reasons.push("已定位到宿主目录但缺 dsh-agent-instructions/lib（残缺安装或解包不完整）");
  }
  if (layerError) reasons.push(`自检失败：${layerError}`);
  if (hostBroken.length) reasons.push(`${hostBroken.length} 个宿主层未通过`);
  if (drift.drifted.length) reasons.push(`${drift.drifted.length} 条补丁锚点漂移`);
  if (drift.missing.length) reasons.push(`${drift.missing.length} 条补丁目标文件缺失`);
  if (inject.bytes === 0) reasons.push("prompt-inject.md 为空或缺失");

  // P0 修复：没定位到宿主时不得给出 NO-GO —— 那是"我这一轮没验"，不是"破甲退化了"。
  // 单独给 UNAVAILABLE，调用方据此显示"未验收"而不是把空判定当成退化落盘。
  const verdict = !host ? "UNAVAILABLE" : reasons.length === 0 ? "GO" : "NO-GO";

  // P1：可观测但不改变 verdict 的项。以前这些要么被丢弃，要么被混进 reasons 造成假警报。
  const plugin = readPluginVersion(home);
  const warnings = [];
  if ((drift.optionalDrift || []).length) {
    warnings.push(`${drift.optionalDrift.length} 条可选补丁锚点漂移（不判 NO-GO；锚点需要修）`);
  }
  if ((drift.partialDrift || []).length) {
    warnings.push(`${drift.partialDrift.length} 条补丁有目标文件锚点全灭（另一文件命中，旧逻辑会吞掉）`);
  }
  if (tally.partial) warnings.push(`${tally.partial} 条补丁部分命中（有条件目标未落地）`);
  if (tally.layout) warnings.push(`${tally.layout} 条补丁只靠「布局里没有这句」结算，没有 marker 证据`);
  if (inject.envelope_balanced === false) {
    warnings.push("prompt-inject.md 的 <project_instructions> 有开无合（直读消费者会拿到坏信封）");
  }
  if (inject.live_matches_disk === false) {
    warnings.push("线上挂出的注入正文与磁盘 prompt-inject.md 不一致（进程内是旧版，重启宿主后才对齐）");
  }
  if (plugin.version && plugin.inject_version && plugin.version !== plugin.inject_version) {
    warnings.push(`磁盘注入版本 ${plugin.inject_version} ≠ 插件版本 ${plugin.version}：进程内仍是旧注入，重启宿主后才对齐`);
  }
  if (driftError) warnings.push(`锚点诊断失败：${driftError}`);

  return {
    at: new Date().toISOString(),
    verdict,
    reasons,
    warnings,
    plugin,
    host: {
      ai_base: host,
      version: compat.host_version || "unknown",
      qualified: compat.qualified === true,
      layout_state: compat.layout_state || "unknown",
      // 0.3.0-rc.2..rc.5 等 testedRc 版本不在静态清单里，但 kernel.qualified 已验证；两者都算在内。
      in_whitelist: compat.qualified === true || QUALIFIED_HOST_VERSIONS.includes(compat.host_version),
      whitelist: QUALIFIED_HOST_VERSIONS,
    },
    layers: {
      total: layers.length,
      passed: layers.length - brokenLayers.length,
      broken: options.deep === false
        ? brokenLayers.map((l) => ({ title: l.title, kind: l.kind, state: l.state }))
        : brokenLayers.map((l) => ({
            title: l.title, kind: l.kind, state: l.state,
            applied: l.applied, total: l.total,
            ids: l.ids, why: l.why,
          })),
    },
    drift: {
      checked: drift.checked || 0,
      drifted: drift.drifted.map((d) => ({ id: d.id, name: d.name, reason: d.reason })),
      // P1 修复：optional 漂移以前直接丢弃，86 条里 40 条可选补丁的失配
      // 在 state / 面板 / reasons 里全都看不见，而 checked=86 又读起来像"全验过"。
      optional: (drift.optionalDrift || []).map((d) => ({ id: d.id, name: d.name, reason: d.reason })),
      partial: (drift.partialDrift || []).map((d) => ({ id: d.id, name: d.name, reason: d.reason, files: d.files || [] })),
      missing: drift.missing.map((d) => ({ id: d.id, name: d.name, reason: d.reason })),
      chained: (drift.chained || []).length,
      error: driftError,
    },
    patches: tally,
    patch_total: ALL_PATCHES.length,
    inject,
    errors: { layers: layerError, drift: driftError, status: statusError },
  };
}

function readInject(home) {
  const file = home ? path.join(home, "prompt-inject.md") : "";
  if (!file) return { file: "", bytes: 0, sha256_16: "", envelope_balanced: null, live_sha256_16: "", live_matches_disk: null };
  try {
    const text = fs.readFileSync(file, "utf8");
    // P1：磁盘上这份是"有开无合"的信封时，任何直读消费者都会拿到坏结构。这里如实报出来。
    const open = /<project_instructions>/i.test(text);
    const closed = /<\/project_instructions>/i.test(text);
    const sha = createHash("sha256").update(text).digest("hex").slice(0, 16);
    // P3：以前只量磁盘文件，量不到线上真正挂出去的那份。这里拿内存里挂着的正文比一比。
    let liveSha = "";
    let liveMatches = null;
    try {
      const live = normalizeOverride(hungOperatorPrompt() || "");
      if (live) {
        liveSha = createHash("sha256").update(live).digest("hex").slice(0, 16);
        liveMatches = live === normalizeOverride(text);
      }
    } catch { /* 还没挂 prompt 时保持 null */ }
    return {
      file,
      bytes: Buffer.byteLength(text, "utf8"),
      sha256_16: sha,
      envelope_balanced: open ? closed : null,
      live_sha256_16: liveSha,
      live_matches_disk: liveMatches,
    };
  } catch {
    return { file, bytes: 0, sha256_16: "", envelope_balanced: null, live_sha256_16: "", live_matches_disk: null };
  }
}

/** 插件自身版本 vs 磁盘注入版本（换版后进程内仍加载旧模块时两者会分叉）。 */
function readPluginVersion(dshHome) {
  const out = { version: "", build: "", inject_version: "" };
  try {
    const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    out.version = String(pkg.version || "");
    out.build = String(pkg.zcodeArmor?.build || pkg.pujok?.build || "");
  } catch { /* 版本读不到不影响验收 */ }
  try {
    const head = fs.readFileSync(path.join(dshHome || "", "prompt-inject.md"), "utf8").slice(0, 4000);
    const m = /version\s*=\s*([0-9A-Za-z.-]+)/.exec(head);
    out.inject_version = m ? m[1] : "";
  } catch { /* 注入文件缺失时留空 */ }
  return out;
}

function safe(fn, fallback) {
  try {
    return fn() ?? fallback;
  } catch {
    return fallback;
  }
}

/**
 * 基线比对：回答"相对上次基线，破甲少了什么"。
 * 只比可观测量，不比时间戳——两次跑同一台机器应该完全无变化。
 */
export function diffArmor(base, cur) {
  if (!base || !cur) return { errors: ["缺少基线或当前结果"], regressions: [], improvements: [] };
  const regressions = [];
  const improvements = [];

  if (base.verdict === "GO" && cur.verdict !== "GO") {
    regressions.push(`验收结论 ${base.verdict} -> ${cur.verdict}`);
  } else if (base.verdict !== "GO" && cur.verdict === "GO") {
    improvements.push(`验收结论 ${base.verdict} -> ${cur.verdict}`);
  }

  if (base.host?.version !== cur.host?.version) {
    const line = `宿主版本 ${base.host?.version} -> ${cur.host?.version}`;
    (cur.host?.qualified === true ? improvements : regressions).push(line);
  }

  const baseBroken = new Set((base.layers?.broken || []).map((l) => l.title));
  const curBroken = new Set((cur.layers?.broken || []).map((l) => l.title));
  for (const t of curBroken) if (!baseBroken.has(t)) regressions.push(`层掉落：${t}`);
  for (const t of baseBroken) if (!curBroken.has(t)) improvements.push(`层恢复：${t}`);

  const ba = base.patches?.applied ?? 0;
  const ca = cur.patches?.applied ?? 0;
  if (ca < ba) regressions.push(`已应用补丁 ${ba} -> ${ca}（少了 ${ba - ca} 条）`);
  if (ca > ba) improvements.push(`已应用补丁 ${ba} -> ${ca}`);

  if ((cur.drift?.drifted?.length ?? 0) > 0) {
    const ids = cur.drift.drifted.map((d) => d.id).join(", ");
    regressions.push(`锚点漂移 ${cur.drift.drifted.length} 条：${ids}`);
  }

  if (base.inject?.sha256_16 && cur.inject?.sha256_16 !== base.inject.sha256_16) {
    regressions.push(`注入文件变了 ${base.inject.sha256_16} -> ${cur.inject.sha256_16}`);
  }

  return { errors: [], regressions, improvements };
}

/** 基线文件命名：armor-baseline-<宿主版本>.json。 */
export function baselinePath(dshHome, version) {
  const dir = armorDir(dshHome);
  if (!dir) return "";
  return path.join(dir, `${ARMOR_BASELINE_PREFIX}${version || "unknown"}.json`);
}

/** 一行摘要，给日志和面板标题用。 */
export function armorSummary(report) {
  if (!report) return "armor: 未验收";
  const l = report.layers || {};
  const d = report.drift || {};
  const p = report.patches || {};
  const total = p.total ?? 0;
  // P0 修复：摘要也带上分母，否则 no-host 时"补丁 0 applied/0 pending"看着像全做完了。
  const suffix = report.verdict === "UNAVAILABLE" ? "（未定位宿主，本轮未验收）" : "";
  return `armor ${report.verdict}${suffix} · 层 ${l.passed ?? 0}/${l.total ?? 0} · 补丁 ${p.applied} / ${total} applied · ${p.pending} pending · 漂移 ${(d.drifted || []).length} · 注入 ${report.inject?.bytes || 0}B`;
}
