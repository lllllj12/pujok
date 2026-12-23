// Updater persisted state: channel, version history, install stamp, auto-update guard.
// Derived from YuJunZhiXue/dsh-purge lib/update.js (MIT, Copyright (c) 2026 小杨).
import fs from "node:fs";
import path from "node:path";
import { atomicWriteSync, findDshHome } from "./core.js";

export const STABLE_REF = "master";
export const BETA_REF = "beta";

function home() {
  try {
    return findDshHome();
  } catch {
    return path.join(process.env.HOME || process.env.USERPROFILE || ".", ".dsh");
  }
}

export function stateDir() {
  return path.join(home(), "pujok-dsh");
}

export function channelStatePath() {
  return path.join(stateDir(), "channel.json");
}

export function historyPath() {
  return path.join(stateDir(), "version-history.json");
}

export function stampPath() {
  return path.join(stateDir(), "installed-rev");
}

export function autoUpdateGuardPath() {
  return path.join(stateDir(), "auto-update-guard.json");
}

export function upstreamStatePath() {
  return path.join(stateDir(), "upstream-state.json");
}

export function readJson(fp) {
  try {
    return JSON.parse(fs.readFileSync(fp, "utf8"));
  } catch {
    return null;
  }
}

export function isBetaName(name) {
  return /(?:^|[-._])(beta|rc|pre|preview|test)(?:\d|$|[-._])/i.test(String(name || ""));
}

/** 上游已下线的测试版本；正式通道不再列出。 */
export function withdrawnVersion(item) {
  const text = [item?.version, item?.ref, item?.id].filter(Boolean).join(" ");
  return /(?:^|[\sv])1\.1\.11-beta/i.test(String(text).replace(/^v/i, " "));
}

/**
 * 拆版本号：核心段保留全部数字段（1.2.3.4 是四段，不能截成 1.2.3），
 * 预发布与 build 元数据分段保留，供 comparePreRelease / compareBuild 逐段比较。
 */
export function splitVersion(raw) {
  const text = String(raw || "").trim().replace(/^v/i, "");
  const plus = text.indexOf("+");
  const plain = plus === -1 ? text : text.slice(0, plus);
  const build = plus === -1 ? "" : text.slice(plus + 1);
  const cut = plain.split("-");
  const core = String(cut[0] || "")
    .split(".")
    .map((n) => {
      const found = /^\d+/.exec(n.trim());
      return found ? Number(found[0]) : 0;
    });
  return { core, pre: cut.slice(1).join("-"), build };
}

/** build 标识符按 semver 规则比较：数字段 < 字母段，字母段内的数字按数值比（b2 > b1）。 */
function compareBuildIdentifier(x, y) {
  if (x === y) return 0;
  const nx = /^\d+$/.test(x);
  const ny = /^\d+$/.test(y);
  if (nx && ny) {
    const d = BigInt(x) - BigInt(y);
    return d === 0n ? 0 : d > 0n ? 1 : -1;
  }
  if (nx !== ny) return nx ? -1 : 1;
  // 字母数字混合：切成数字/非数字片段逐个比，避免 b10 < b9 这类字典序错误。
  const xs = String(x).match(/\d+|\D+/g) || [];
  const ys = String(y).match(/\d+|\D+/g) || [];
  for (let i = 0; i < Math.max(xs.length, ys.length); i += 1) {
    const a = xs[i];
    const b = ys[i];
    if (a === undefined) return -1;
    if (b === undefined) return 1;
    const ax = /^\d+$/.test(a);
    const by = /^\d+$/.test(b);
    if (ax && by) {
      const d = BigInt(a) - BigInt(b);
      if (d !== 0n) return d > 0n ? 1 : -1;
      continue;
    }
    if (a !== b) return a > b ? 1 : -1;
  }
  return 0;
}

export function compareBuild(a, b) {
  if (!a && !b) return 0;
  if (!a) return -1;
  if (!b) return 1;
  const xs = String(a).split(".");
  const ys = String(b).split(".");
  for (let i = 0; i < Math.max(xs.length, ys.length); i += 1) {
    const x = xs[i];
    const y = ys[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const c = compareBuildIdentifier(x, y);
    if (c !== 0) return c;
  }
  return 0;
}

export function comparePreRelease(a, b) {
  if (!a && !b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  const xs = String(a).split(".");
  const ys = String(b).split(".");
  for (let i = 0; i < Math.max(xs.length, ys.length); i += 1) {
    const x = xs[i];
    const y = ys[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) {
      const d = BigInt(x) - BigInt(y);
      if (d !== 0n) return d > 0n ? 1 : -1;
      continue;
    }
    // semver：纯数字标识符优先级低于字母/数字混合标识符。
    if (nx !== ny) return nx ? -1 : 1;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

export function versionIsNewer(remote, local) {
  if (!remote) return false;
  if (!local) return true;
  if (String(remote) === String(local)) return false;
  const a = splitVersion(remote);
  const b = splitVersion(local);
  // 核心段逐段比，长度取双方较长者：1.2.3.4 > 1.2.3，1.2.3 与 1.2.3.0 判等。
  const segments = Math.max(a.core.length, b.core.length);
  for (let i = 0; i < segments; i += 1) {
    const x = a.core[i] ?? 0;
    const y = b.core[i] ?? 0;
    if (x !== y) return x > y;
  }
  // 预发布段逐段比：rc.2 < rc.10（字符串直接比会把 rc.2 判成更新），正式版 > 预发布。
  const pre = comparePreRelease(a.pre, b.pre);
  if (pre !== 0) return pre > 0;
  // build 元数据只在核心与预发布都相同时才参与比较；
  // 一侧没有 build（如 1.0.0 对 1.0.0+b1）不构成"更新"，不能把稳定版判成更旧。
  if (!a.build || !b.build) return false;
  return compareBuild(a.build, b.build) > 0;
}

export function latestStableVersion(versions) {
  let best = "";
  for (const item of versions || []) {
    if (!item || item.channel === "beta") continue;
    if (item.source === "upstream") continue;
    const ver = String(item.version || "").replace(/^v/i, "");
    if (!/^\d+\.\d+\.\d+/.test(ver) || isBetaName(ver)) continue;
    if (!best || versionIsNewer(ver, best)) best = ver;
  }
  return best;
}

export function sameRev(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  // 只有 git sha（hex）才允许短前缀比较；apply:<version> 这类占位符必须整串相等，
  // 否则 apply:1.6.2 会被当成和 apply:1.6.27 是同一个修订。
  const isSha = /^[0-9a-f]{7,40}$/i.test(a) && /^[0-9a-f]{7,40}$/i.test(b);
  if (!isSha) return false;
  return a.startsWith(b) || b.startsWith(a);
}

export function normalizeChannel(value) {
  return String(value || "").toLowerCase() === "beta" ? "beta" : "stable";
}

/**
 * 只读：读路径绝不写盘（P2）。发现磁盘内容需要规整时返回 needsRepair:true，
 * 由调用方显式调用 repairChannelState()（或下一次 writeChannelState）落盘。
 * needsRepair 设为不可枚举，保证把返回值展开/序列化给界面时行为与旧版一致。
 */
export function readChannelState() {
  const raw = readJson(channelStatePath()) || {};
  const stored = String(raw.channel || "").toLowerCase();
  const pin = typeof raw.pin === "string" ? raw.pin.trim() : "";
  const channel = stored === "beta" ? "beta" : "stable";
  const state = {
    channel,
    // 测试版分支/标签不能做 pin：它们由通道自己跟随。
    pin: isBetaName(pin) || pin === BETA_REF ? "" : pin,
  };
  const needsRepair = (stored === "beta") !== (channel === "beta") || state.pin !== pin;
  Object.defineProperty(state, "needsRepair", {
    value: needsRepair,
    enumerable: false,
    configurable: true,
  });
  return state;
}

/** 显式修复入口：仅当读到的状态与磁盘不一致时才写一次，返回规整后的状态。 */
export function repairChannelState() {
  const state = readChannelState();
  if (!state.needsRepair) return state;
  return writeChannelState(state);
}

export function writeChannelState(next) {
  const state = {
    channel: normalizeChannel(next?.channel),
    pin: typeof next?.pin === "string" ? next.pin.trim() : "",
  };
  atomicWriteSync(channelStatePath(), `${JSON.stringify(state, null, 2)}\n`);
  return state;
}

export function readHistory() {
  const raw = readJson(historyPath());
  const rows = Array.isArray(raw) ? raw : [];
  return rows.filter((item) => item && !withdrawnVersion(item));
}

export function pushHistory(entry) {
  if (!entry || !entry.ref) return [];
  const next = [entry, ...readHistory().filter((item) => item && item.ref !== entry.ref)].slice(0, 20);
  atomicWriteSync(historyPath(), `${JSON.stringify(next, null, 2)}\n`);
  return next;
}

export function readStamp() {
  try {
    return fs.readFileSync(stampPath(), "utf8").trim();
  } catch {
    return "";
  }
}

export function writeStamp(value) {
  if (!value) return "";
  atomicWriteSync(stampPath(), `${value}\n`);
  return String(value);
}

export function readAutoUpdateGuard() {
  const raw = readJson(autoUpdateGuardPath());
  if (!raw || typeof raw !== "object") return null;
  return {
    ref: String(raw.ref || ""),
    sha: String(raw.sha || ""),
    version: String(raw.version || ""),
    at: String(raw.at || ""),
  };
}

/** 自动更新成功后落戳，防止"宿主还没重启 → 再次判定有更新 → 反复安装"的死循环。 */
export function markAutoUpdateGuard(ref, value = "") {
  const raw = String(value || "");
  const looksLikeSha = /^[0-9a-f]{7,40}$/i.test(raw);
  const entry = {
    ref: String(ref || ""),
    sha: looksLikeSha || !raw ? raw : "",
    version: looksLikeSha ? "" : raw,
    at: new Date().toISOString(),
  };
  atomicWriteSync(autoUpdateGuardPath(), `${JSON.stringify(entry, null, 2)}\n`);
  return entry;
}

export const AUTO_UPDATE_GUARD_TTL_MS = 12 * 60 * 60 * 1000;

export function guardIsFresh(guard, now = Date.now()) {
  if (!guard || !guard.at) return false;
  const at = Date.parse(guard.at);
  if (!Number.isFinite(at)) return false;
  return now - at < AUTO_UPDATE_GUARD_TTL_MS;
}

export function readUpstreamState() {
  const raw = readJson(upstreamStatePath());
  if (!raw || typeof raw !== "object") return null;
  return {
    ref: String(raw.ref || ""),
    dir: String(raw.dir || ""),
    sha: String(raw.sha || ""),
    at: String(raw.at || ""),
  };
}

export function writeUpstreamState(next) {
  const entry = {
    ref: String(next?.ref || ""),
    dir: String(next?.dir || ""),
    sha: String(next?.sha || ""),
    at: new Date().toISOString(),
  };
  atomicWriteSync(upstreamStatePath(), `${JSON.stringify(entry, null, 2)}\n`);
  return entry;
}
