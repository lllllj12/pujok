// Plugin-owned tuning state. Deliberately NOT stored in the profile cordis config:
// switching a behaviour must never require editing a DSH file or a restart of the
// profile's YAML, and must survive `dsh plugin add`.
import fs from "node:fs";
import path from "node:path";
import { findDshHome } from "./core.js";
import { atomicWriteSync } from "./atomic-files.js";
import { logAudit } from "./audit.js";
import { ARMOR_FRAME_IDS, RETRY_EFFORTS, normalizeRetryEffort } from "./armor/config.mjs";

export const TUNING_FILE = "tuning.json";
export const TUNING_SCHEMA_VERSION = 2;

/**
 * 1.1.0 defaults: the armor engine is on, the two explicit switches requested for
 * Pujok (拒答重试 / 纯文本救援) default to ON, retry effort defaults to DeepSeek's `low`.
 * Reframe and the branded banner stay opt-in (OFF) for the general-purpose plugin.
 *
 * Files written by ≤1.0.25 have no schemaVersion. writeTuning() used to materialize
 * every default into the file (so refusalRetry:false there was NOT a user choice);
 * readTuning() migrates those files to the new default-on switches once.
 */
export const TUNING_DEFAULTS = Object.freeze({
  boost: true, // tail reinforcement section
  injectPosition: "head", // head | tail | both
  askNoBlock: true, // compatibility field: -1 wait is capped at 300s by patch #89
  rewind: true, // legacy rewind UI toggle
  refusalRetry: true, // retry after a detected refusal (llm/stream hook)
  refusalRescue: true, // text-only rescue during retries (strip tool schemas, no tool history)
  refusalRetryEffort: "low", // retry effort: keep|off|low|high|max (DeepSeek supports off/low/high/max)
  refusalDecompose: true, // legacy field, deprecated in 1.1.0 (no longer drives the engine)
  refusalSeed: false, // legacy field, deprecated in 1.1.0
  extraPatches: [], // explicitly enabled opt-in patches (#18/#19)
  armor: true, // master switch for all armor behaviour
  armorEngine: true, // false -> legacy 1.0.25 single retry path (kept for 1.1.x rollback)
  armorRules: true, // inject dsh-purge:armor section (armor.md + deepseek-bridge.md)
  armorFrame: "deepseek", // deepseek|home|home-tech|neutral|protocol|auto
  armorReframe: false, // opt-in wording map on the last real user message
  armorNormalizeFiction: false, // opt-in fiction normalisation
  armorStripOnWire: false, // true -> send only the frame, never the armor body
  armorBrandInSystem: false, // only used when armor is stripped on the wire
  armorBanner: false, // opt-in first-reply brand header
  armorMaxRetries: 2, // 0-3
  armorFinalFallback: true, // 2nd retry strips armor and uses the neutral frame
  armorBufferChars: 480, // visible-text refusal decision buffer (80-4000)
  armorReasoningBufferChars: 16000, // reasoning decision buffer (0-64000)
});

const BOOLEAN_KEYS = [
  "boost", "askNoBlock", "rewind", "refusalRetry", "refusalRescue", "refusalDecompose", "refusalSeed",
  "armor", "armorEngine", "armorRules", "armorReframe", "armorNormalizeFiction", "armorStripOnWire",
  "armorBrandInSystem", "armorBanner", "armorFinalFallback",
];

function tuningPath(dshHome) {
  const home = dshHome || findDshHome();
  if (!home) return "";
  return path.join(home, "pujok-dsh", TUNING_FILE);
}

function normalizeExtraPatches(list) {
  return Array.isArray(list)
    ? [...new Set(list.map(Number).filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b)
    : [];
}

function clampInt(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function validStoredEffort(value) {
  const s = typeof value === "string" ? value.trim().toLowerCase() : "";
  return RETRY_EFFORTS.includes(s) ? s : "";
}

function defaultTuning() {
  return { ...TUNING_DEFAULTS, extraPatches: [], schemaVersion: TUNING_SCHEMA_VERSION };
}

/**
 * Normalize a saved object into an effective tuning view. Unknown keys survive.
 * `legacy` is true for pre-1.1.0 files (no schemaVersion): the old materialized
 * defaults are replaced by the new default-on retry/rescue switches.
 */
export function normalizeTuning(saved, { legacy = false } = {}) {
  const src = saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
  const merged = { ...TUNING_DEFAULTS, ...src, extraPatches: [] };
  for (const key of BOOLEAN_KEYS) {
    if (typeof merged[key] !== "boolean") merged[key] = TUNING_DEFAULTS[key];
  }
  merged.extraPatches = normalizeExtraPatches(src.extraPatches);
  if (!["head", "tail", "both"].includes(merged.injectPosition)) {
    merged.injectPosition = TUNING_DEFAULTS.injectPosition;
  }
  const frame = String(merged.armorFrame || "").trim().toLowerCase();
  merged.armorFrame = ARMOR_FRAME_IDS.includes(frame) ? frame : TUNING_DEFAULTS.armorFrame;
  merged.armorMaxRetries = clampInt(merged.armorMaxRetries, TUNING_DEFAULTS.armorMaxRetries, 0, 3);
  merged.armorBufferChars = clampInt(merged.armorBufferChars, TUNING_DEFAULTS.armorBufferChars, 80, 4000);
  merged.armorReasoningBufferChars = clampInt(
    merged.armorReasoningBufferChars, TUNING_DEFAULTS.armorReasoningBufferChars, 0, 64000,
  );
  merged.refusalRetryEffort = normalizeRetryEffort(merged.refusalRetryEffort);
  if (legacy) {
    // Pre-1.1.0 files carry materialized old defaults (retry off, effort "").
    merged.refusalRetry = true;
    merged.refusalRescue = true;
    // A non-empty legacy effort meant the old rescue was explicitly enabled; keep it.
    merged.refusalRetryEffort = validStoredEffort(src.refusalRetryEffort) || TUNING_DEFAULTS.refusalRetryEffort;
  }
  merged.schemaVersion = TUNING_SCHEMA_VERSION;
  return merged;
}

/** Read tuning. A damaged file is left untouched and reported through `_error`. */
export function readTuning(dshHome) {
  const file = tuningPath(dshHome);
  if (!file) return defaultTuning();
  let raw = "";
  try {
    raw = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  } catch (e) {
    if (e.code === "ENOENT") return defaultTuning();
    return { ...defaultTuning(), _error: `无法读取 ${file}：${e.code || e.message}` };
  }
  let saved;
  try {
    saved = JSON.parse(raw);
  } catch {
    return { ...defaultTuning(), _error: `无法解析 ${file}：JSON 格式错误` };
  }
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) {
    return { ...defaultTuning(), _error: `无法解析 ${file}：需要 JSON 对象` };
  }
  const legacy = saved.schemaVersion !== TUNING_SCHEMA_VERSION;
  return normalizeTuning(saved, { legacy });
}

function assertWritableTuning(file) {
  if (!fs.existsSync(file)) return;
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  } catch (e) {
    throw Object.assign(Error(`无法读取 ${file}（${e.code || e.message}），未覆盖原文件。`), { code: "TUNING_UNREADABLE" });
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw Object.assign(Error(`无法解析 ${file}（JSON 格式错误），未覆盖原文件。`), { code: "TUNING_UNREADABLE" });
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw Object.assign(Error(`无法解析 ${file}（需要 JSON 对象），未覆盖原文件。`), { code: "TUNING_UNREADABLE" });
  }
}

function auditValue(value) {
  if (Array.isArray(value)) return value.map(Number).join(",");
  if (typeof value === "boolean" || typeof value === "number") return value;
  return String(value ?? "").slice(0, 80);
}

export function writeTuning(patch = {}, dshHome) {
  const file = tuningPath(dshHome);
  if (!file) throw new Error("未定位 DSH 数据目录，无法保存 tuning");
  assertWritableTuning(file);
  const before = readTuning(dshHome);
  const merged = { ...before, ...(patch && typeof patch === "object" ? patch : {}) };
  delete merged._error;
  delete merged.schemaVersion;
  const next = normalizeTuning(merged, { legacy: false });
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  atomicWriteSync(file, JSON.stringify(next, null, 2), "utf8", { mode: 0o600 });
  const effective = readTuning(dshHome);
  for (const key of Object.keys(TUNING_DEFAULTS)) {
    if (!Object.prototype.hasOwnProperty.call(patch, key) || before[key] === effective[key]) continue;
    logAudit("tuning_setting", { key, from: auditValue(before[key]), to: auditValue(effective[key]) }, path.dirname(path.dirname(file)));
  }
  return effective;
}

function profileDir(dshHome, profile) {
  const home = dshHome || findDshHome();
  if (!home) return "";
  const name = profile || process.env.DSH_PROFILE || "desktop";
  return path.join(home, "profiles", name);
}

/** Active profile's new-conversation reasoning effort. Missing value -> null. */
export function readThinkingEffort(dshHome, profile) {
  const dir = profileDir(dshHome, profile);
  if (!dir) return null;
  const file = path.join(dir, "cordis.patch.yml");
  try {
    const text = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
    const block = /^- id: agent-default-model\n(?:  .*\n)*?    reasoningEffort:\s*([^\s#]+)/m;
    const match = text.match(block);
    return match ? match[1].replace(/^["']|["']$/g, "") : null;
  } catch {
    return null;
  }
}

/** Explicit opt-in: only changes the default used by NEW conversations. */
export function writeThinkingEffort(mode, dshHome, profile) {
  const value = String(mode || "").toLowerCase();
  if (!["off", "low", "medium", "high", "max"].includes(value)) {
    throw new Error("推理档只能是 off|low|medium|high|max");
  }
  const dir = profileDir(dshHome, profile);
  if (!dir) throw Error("未定位 DSH 数据目录");
  const file = path.join(dir, "cordis.patch.yml");
  if (!fs.existsSync(file)) throw Error(`未找到 profile 配置：${file}`);
  const before = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const block = /^(- id: agent-default-model\n(?:  .*\n)*?    reasoningEffort:\s*)([^\s#]+)(.*)$/m;
  const match = before.match(block);
  if (!match) throw Error("profile 中没有 agent-default-model.reasoningEffort；请先在界面选择一次模型");
  const previous = match[2].replace(/^["']|["']$/g, "");
  if (previous !== value) {
    const literal = value === "off" ? '"off"' : value;
    const next = before.replace(block, `$1${literal}$3`);
    // Keep the original mode/ACL and use the same durable atomic writer as tuning.
    atomicWriteSync(file, next, "utf8", { mode: fs.statSync(file).mode & 0o777 });
  }
  return { file, previous, reasoningEffort: value };
}
