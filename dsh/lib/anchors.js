// 本地重锚覆盖：宿主升级把锚点改坏时，允许把某条补丁的某个 pattern
// 换成"从当前宿主里取出来的真实片段"，而不去改插件源码。
//
// 覆盖存在 $DSH_HOME/dsh-purge/anchor-overrides.json：
//   { "24": { "0": { "pattern": "...", "at": "...", "host": "0.2.1-rc.2" } } }
// apply 时会叠加到补丁表上；清掉文件即恢复出厂锚点。
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { computeClientSignature } from "./client-state.js";

// 故意不 import core：core 会 import 本模块，形成循环依赖。
// 这里只需要"数据目录"，用同样的解析顺序即可。
function dshHome() {
  const env = String(process.env.DSH_HOME || "").trim();
  if (env) return env;
  return path.join(os.homedir(), ".dsh");
}

export const OVERRIDES_FILE = "anchor-overrides.json";

function file(explicit) {
  const home = explicit || dshHome();
  if (!home) return "";
  return path.join(home, "pujok-dsh", OVERRIDES_FILE);
}

function readJsonObject(fp) {
  if (!fp) return {};
  try {
    const data = JSON.parse(fs.readFileSync(fp, "utf8"));
    return data && typeof data === "object" ? data : {};
  } catch {
    return {};
  }
}

export function anchorPackDir(home) {
  const h = home || dshHome();
  return h ? path.join(h, "pujok-dsh", "anchors") : "";
}

export function anchorPackPath(home, clientKey) {
  const dir = anchorPackDir(home);
  return dir && clientKey ? path.join(dir, `${clientKey}.json`) : "";
}

function currentIdentity() {
  try {
    const sig = computeClientSignature();
    return sig && sig.clientKey ? { clientKey: sig.clientKey, app: sig.app || null } : null;
  } catch {
    return null;
  }
}

/**
 * 版本锚点包：按客户端 clientKey 分包，记录该客户端上实测可用的重锚。
 * 结构 { version:1, clientKey, app, updatedAt, overrides:{ <patchId>: { <index>: {pattern,...} } } }。
 */
export function readAnchorPack(home, identity = null) {
  const id = identity || currentIdentity();
  if (!id || !id.clientKey) return null;
  const fp = anchorPackPath(home, id.clientKey);
  if (!fp) return null;
  const raw = readJsonObject(fp);
  const overrides = raw && raw.overrides && typeof raw.overrides === "object" ? raw.overrides : {};
  return { path: fp, clientKey: id.clientKey, app: raw.app || id.app || null, updatedAt: raw.updatedAt || "", overrides };
}

function writeAnchorPack(home, pack) {
  const fp = anchorPackPath(home, pack.clientKey);
  if (!fp) return false;
  fs.mkdirSync(path.dirname(fp), { recursive: true, mode: 0o700 });
  const tmp = `${fp}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(pack, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, fp);
  return true;
}

function writePackEntry(home, patchKey, indexKey, entry) {
  const id = currentIdentity();
  if (!id || !id.clientKey) return false;
  const pack = readAnchorPack(home, id) || { version: 1, clientKey: id.clientKey, app: id.app, updatedAt: "", overrides: {} };
  pack.version = pack.version || 1;
  pack.clientKey = id.clientKey;
  pack.app = id.app || pack.app || null;
  pack.overrides = pack.overrides && typeof pack.overrides === "object" ? pack.overrides : {};
  pack.overrides[patchKey] = pack.overrides[patchKey] || {};
  pack.overrides[patchKey][indexKey] = {
    ...entry,
    clientKey: id.clientKey,
    appVersion: id.app?.version || "",
    appBuild: id.app?.build || "",
  };
  pack.updatedAt = new Date().toISOString();
  return writeAnchorPack(home, pack);
}

function removePackEntry(home, patchKey, indexKey) {
  const id = currentIdentity();
  if (!id || !id.clientKey) return false;
  const pack = readAnchorPack(home, id);
  if (!pack) return false;
  if (indexKey === undefined) delete pack.overrides[patchKey];
  else if (pack.overrides[patchKey]) {
    delete pack.overrides[patchKey][indexKey];
    if (Object.keys(pack.overrides[patchKey]).length === 0) delete pack.overrides[patchKey];
  }
  pack.updatedAt = new Date().toISOString();
  return writeAnchorPack(home, pack);
}

/** 合并：手工 anchor-overrides.json 优先于版本锚点包（包是垫底/归档）。 */
function mergeOverrideMaps(packMap, manualMap) {
  const out = {};
  for (const [pid, rows] of Object.entries(packMap || {})) {
    if (!rows || typeof rows !== "object") continue;
    out[pid] = { ...rows };
  }
  for (const [pid, rows] of Object.entries(manualMap || {})) {
    if (!rows || typeof rows !== "object") continue;
    out[pid] = { ...(out[pid] || {}), ...rows };
  }
  return out;
}

export function readOverrides(dshHome) {
  const manual = readJsonObject(file(dshHome));
  let pack = null;
  try { pack = readAnchorPack(dshHome); } catch { /* 包损坏时只用手工覆盖 */ }
  const merged = mergeOverrideMaps(pack?.overrides, manual);
  return merged && typeof merged === "object" ? merged : {};
}

export function writeOverride(dshHome, patchId, index, pattern, extra = {}) {
  const fp = file(dshHome);
  if (!fp) throw new Error("未定位 DSH 数据目录，无法写重锚覆盖");
  const all = readJsonObject(fp);
  const key = String(patchId);
  all[key] = all[key] || {};
  const entry = {
    pattern,
    at: new Date().toISOString(),
    ...extra,
  };
  all[key][String(index)] = entry;
  fs.mkdirSync(path.dirname(fp), { recursive: true, mode: 0o700 });
  fs.writeFileSync(fp, JSON.stringify(all, null, 2), { mode: 0o600 });
  // 同步归档到当前客户端版本的锚点包（写不进去不影响手工覆盖）。
  try { writePackEntry(dshHome, key, String(index), entry); } catch { /* ignore */ }
  return all;
}

export function clearOverride(dshHome, patchId, index) {
  const fp = file(dshHome);
  const all = readJsonObject(fp);
  const key = String(patchId);
  if (all[key]) {
    if (index === undefined) delete all[key];
    else delete all[key][String(index)];
    if (all[key] && Object.keys(all[key]).length === 0) delete all[key];
    if (fp) fs.writeFileSync(fp, JSON.stringify(all, null, 2), { mode: 0o600 });
  }
  try { removePackEntry(dshHome, key, index === undefined ? undefined : String(index)); } catch { /* ignore */ }
  return all;
}

/** 把覆盖叠到一条补丁的 replacements 上（不改原对象）。 */
export function applyOverrides(patch, overrides) {
  const all = overrides || {};
  const mine = all[String(patch && patch.id)];
  if (!mine) return patch;
  const list = Array.isArray(patch.replacements)
    ? patch.replacements.slice()
    : (patch.patterns ?? []).map((pat) => ({ pattern: pat, replace: patch.replace }));
  let changed = false;
  for (const [index, entry] of Object.entries(mine)) {
    const i = Number(index);
    if (!Number.isInteger(i) || i < 0 || i >= list.length) continue;
    if (!entry || typeof entry.pattern !== "string" || !entry.pattern) continue;
    list[i] = { ...list[i], pattern: entry.pattern };
    changed = true;
  }
  if (!changed) return patch;
  return { ...patch, replacements: list, overridden: true };
}
