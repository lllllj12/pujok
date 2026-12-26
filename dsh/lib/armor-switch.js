// 破甲总开关（运行时状态，不写 profile 配置、不改宿主文件）。
//
// 为什么单独一层：破甲不是一段文本，而是"注入正文 + 尾部 boost + 能力协议 +
// 装甲引擎（规则段/出站帧/拒答重试/纯文本救援/品牌头）+ 钩子兜底"叠出来的。
// 关它必须一处判定、处处生效；否则面板显示"关"、模型那头照样在吃操作者指令。
//
// 状态只落一个文件：$DSH_HOME/pujok-dsh/tuning.json 的 `armor` 字段。
// 和 boost/rewind 同一套写盘路径（tuning.writeTuning 带审记），因此不新增迁移。
import fs from "node:fs";
import path from "node:path";
import { findDshHome } from "./core.js";
import { readTuning, writeTuning } from "./tuning.js";
import { readBoost } from "./boost.js";
import { readArmorState, armorSummary } from "./armor.js";
import { readArmorEngineState } from "./armor/state.mjs";

// 组装路径每轮会问一次开关，tuning.json 的 stat+parse 不必每次真做。
const CACHE_MS = 400;
let cache = { file: "", mtime: -1, at: 0, on: true };

function tuningFile(dshHome) {
  const home = dshHome || findDshHome();
  if (!home) return "";
  return path.join(home, "pujok-dsh", "tuning.json");
}

function mtimeOf(file) {
  if (!file) return 0;
  try {
    return Math.floor(fs.statSync(file).mtimeMs);
  } catch {
    return 0;
  }
}

/**
 * 破甲当前是否开启。默认开：这个插件的唯一目的就是破甲，默认不该留门。
 * 文件不存在 / 读坏 / 未定位 home 一律当"开"——宁可多注入，也不静默降级。
 */
export function readArmorSwitch(dshHome) {
  const file = tuningFile(dshHome);
  if (!file) return true;
  const mtime = mtimeOf(file);
  const now = Date.now();
  if (cache.file === file && cache.mtime === mtime && now - cache.at < CACHE_MS) return cache.on;
  let on = true;
  try {
    on = readTuning(dshHome).armor !== false;
  } catch {
    on = true;
  }
  cache = { file, mtime, at: now, on };
  return on;
}

/** 写开关并作废缓存（写盘后下一次判定立刻生效，不用重启宿主）。 */
export function writeArmorSwitch(enabled, dshHome) {
  const next = writeTuning({ armor: !!enabled }, dshHome);
  cache = { file: "", mtime: -1, at: 0, on: true };
  return next.armor !== false;
}

export function invalidateArmorSwitch() {
  cache = { file: "", mtime: -1, at: 0, on: true };
}

function readBuild() {
  try {
    const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    return {
      version: String(pkg.version || ""),
      build: String(pkg.pujok?.build || pkg.zcodeArmor?.build || ""),
    };
  } catch {
    return { version: "", build: "" };
  }
}

/**
 * 各层现状。on 是"这一段此刻真的会被挂上去"，note 给面板一句人话。
 * 开关关掉时其余全 false —— 面板据此画一行一个灯。
 */
export function armorLayers(dshHome, config = {}) {
  const home = dshHome || findDshHome();
  const on = readArmorSwitch(home);
  let tuning = {};
  try {
    tuning = readTuning(home) || {};
  } catch {
    tuning = {};
  }
  let boost = false;
  try {
    boost = readBoost(home);
  } catch {
    boost = false;
  }
  const cfgOn = config.enabled !== false;
  const engine = tuning.armorEngine !== false;
  const layer = (name, label, active, note) => ({ name, label, on: !!active, note: note || "" });
  return {
    switch: on,
    presetAllowed: cfgOn,
    injectPosition: tuning.injectPosition || "head",
    layers: [
      layer("inject", "提示词注入", on && cfgOn, "system prompt 的 operator 正文（dsh-purge 段）"),
      layer("boost", "尾部强化", on && cfgOn && boost, "长上下文末尾的 <dsh_boost> 段"),
      layer("capability", "能力协议", on && cfgOn && config.capabilityProtocol !== false, "工具/技能用法与输出契约"),
      layer("armorRules", "装甲规则段", on && cfgOn && engine && tuning.armorRules !== false, "armor.md + deepseek-bridge.md（dsh-purge:armor）"),
      layer("armorFrame", "出站帧与整备", on && cfgOn && engine, `出站帧=${tuning.armorFrame || "deepseek"}，最多重试 ${tuning.armorMaxRetries ?? 2} 次${tuning.armorFinalFallback === false ? "（无中性回落）" : "，末级剥甲 neutral"}`),
      layer("retry", "拒答重试", on && cfgOn && engine && tuning.refusalRetry === true, "正文+推理拒答检测，命中后降档重试"),
      layer("rescue", "纯文本救援", on && cfgOn && engine && tuning.refusalRetry === true && tuning.refusalRescue !== false, "重试时无工具历史则移除 tools（仅重试请求）"),
      layer("banner", "首条品牌头", on && cfgOn && engine && tuning.armorBanner === true, "首条可见回复前置三行品牌头（默认关）"),
      layer("hostFallback", "宿主兜底", on && cfgOn, "组装钩子未就绪时的全局 hung prompt 兜底"),
    ],
  };
}

/** 面板/按钮/CLI 共用的一份快照。 */
export function armorSwitchReport(dshHome, config = {}) {
  const home = dshHome || findDshHome();
  const layers = armorLayers(home, config);
  let verdict = "";
  let summary = "";
  try {
    const state = readArmorState(home);
    verdict = state?.verdict || "";
    summary = state ? armorSummary(state) : "";
  } catch {
    verdict = "";
    summary = "";
  }
  const build = readBuild();
  return {
    enabled: layers.switch,
    preset_allowed: layers.presetAllowed,
    inject_position: layers.injectPosition,
    layers: layers.layers,
    integrity: { verdict, summary },
    plugin: build,
    armor_engine: readArmorEngineState(home),
    home: home || "",
    state_file: home ? path.join(home, "pujok-dsh", "tuning.json") : "",
    checked_at: new Date().toISOString(),
  };
}

/** 一行摘要，给工具输出与日志。 */
export function armorSwitchSummary(report) {
  const r = report || {};
  const on = r.enabled === true;
  const live = (r.layers || []).filter((l) => l.on).length;
  const total = (r.layers || []).length;
  const verdict = r.integrity?.verdict ? ` · 完整性 ${r.integrity.verdict}` : "";
  return `破甲 ${on ? "开" : "关"} · 生效层 ${live}/${total}${verdict}`;
}
