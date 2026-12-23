// [pujok-dsh] 客户端签名：识别“客户端换版 / 新 asar 到来”，不依赖版本号单点。
//
// 签名只取稳定身份：安装位置 + 生效 app 的 name/version/buildCommit。
// 生效 app 优先读 resources/app.asar 里的 package.json（官方更新先落 asar），
// 没有 asar 才读 resources/app/package.json（已解包/已打补丁态）。
// 这样“密封 asar → 解包后挪走 asar”前后签名保持一致，不会自己触发再次更新。
// asar 的 size/mtime 只作为诊断字段记录，不参与签名。
//
// 状态存放在 $DSH_HOME/pujok-dsh/client-state.json；没有记录时视为“未知”，
// 不算更新事件（首次安装/首次启动不会凭空自动重打）。

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";

const STATE_DIR = "pujok-dsh";
const STATE_FILE = "client-state.json";

// 读 asar 原始字节：Electron 的 fs 会把 asar 当虚拟目录，必须用 original-fs。
let rawFs = fs;
try {
  if (process.versions.electron) rawFs = createRequire(import.meta.url)("original-fs");
} catch { /* 非 electron 或没有 original-fs 时退回 node:fs */ }

function sha256(text) {
  return createHash("sha256").update(String(text)).digest("hex");
}

function readJson(fp) {
  try {
    return JSON.parse(fs.readFileSync(fp, "utf8"));
  } catch {
    return null;
  }
}

function readAppPackage(pkgPath) {
  const pkg = readJson(pkgPath);
  if (!pkg || typeof pkg !== "object") return null;
  return {
    name: String(pkg.name || ""),
    version: String(pkg.version || ""),
    build: String(pkg.buildCommit || pkg.dshBuildCommit || ""),
  };
}

/** 从 asar 里只读一个文件（当前只需要根 package.json；不依赖 Electron 的 asar 支持）。 */
export function readAsarEntry(asarPath, entryName = "package.json") {
  let fd = -1;
  try {
    fd = rawFs.openSync(asarPath, "r");
    const pre = Buffer.alloc(16);
    if (rawFs.readSync(fd, pre, 0, 16, 0) !== 16) return null;
    if (pre.readUInt32LE(0) !== 4) return null;
    const headerSize = pre.readUInt32LE(4);
    const jsonSize = pre.readUInt32LE(12);
    if (!Number.isFinite(headerSize) || !Number.isFinite(jsonSize) || jsonSize <= 0 || jsonSize > 16 * 1024 * 1024) return null;
    const jsonBuf = Buffer.alloc(jsonSize);
    if (rawFs.readSync(fd, jsonBuf, 0, jsonSize, 16) !== jsonSize) return null;
    const header = JSON.parse(jsonBuf.toString("utf8"));
    const entry = header?.files?.[entryName];
    if (!entry || entry.unpacked === true || entry.link !== undefined || entry.files) return null;
    const size = Number(entry.size);
    const offset = Number(entry.offset);
    if (!Number.isSafeInteger(size) || size < 0 || !Number.isSafeInteger(offset) || offset < 0) return null;
    const data = Buffer.alloc(size);
    if (size > 0 && rawFs.readSync(fd, data, 0, size, 8 + headerSize + offset) !== size) return null;
    return data.toString("utf8");
  } catch {
    return null;
  } finally {
    try { if (fd >= 0) rawFs.closeSync(fd); } catch { /* ignore */ }
  }
}

function readAsarPackage(asarPath) {
  try {
    const text = readAsarEntry(asarPath, "package.json");
    if (!text) return null;
    const pkg = JSON.parse(text);
    return {
      name: String(pkg.name || ""),
      version: String(pkg.version || ""),
      build: String(pkg.buildCommit || pkg.dshBuildCommit || ""),
    };
  } catch {
    return null;
  }
}

/** DSH_BASE 可能是 .../resources/app/dsh，也可能是 .../node_modules/@deepseek-ai；尽量推出 resources。 */
function resourcesFromEnvBase(env = process.env) {
  const raw = String(env.DSH_BASE || "").trim();
  if (!raw) return "";
  const base = path.normalize(raw);
  const parts = base.split(path.sep);
  const i = parts.lastIndexOf("app");
  if (i > 0 && parts[i - 1] === "resources") return parts.slice(0, i).join(path.sep);
  if (parts[i - 2] === "resources") return parts.slice(0, i - 1).join(path.sep);
  return "";
}

function defaultResourcesPath(options = {}) {
  if (options.resourcesPath) return path.normalize(options.resourcesPath);
  if (process.versions.electron && process.resourcesPath) return path.normalize(process.resourcesPath);
  const fromEnv = resourcesFromEnvBase();
  if (fromEnv) return fromEnv;
  if (options.execPath) {
    const cand = path.join(path.dirname(options.execPath), "resources");
    if (fs.existsSync(cand)) return cand;
  }
  return "";
}

function hostVersions(aiBase) {
  const out = {};
  if (!aiBase) return out;
  for (const name of ["dsh-agent-loop", "dsh-system-prompt", "dsh-agent-instructions"]) {
    const pkg = readJson(path.join(aiBase, name, "package.json"));
    if (pkg && pkg.version) out[name] = String(pkg.version);
  }
  return out;
}

function aiBaseFromOptions(options = {}) {
  const raw = options.aiBase || process.env.DSH_BASE || "";
  if (!raw) return "";
  const norm = path.normalize(String(raw));
  if (path.basename(norm) === "@deepseek-ai") return norm;
  const a = path.join(norm, "node_modules", "@deepseek-ai");
  if (fs.existsSync(a)) return a;
  const b = path.join(norm, "dsh", "node_modules", "@deepseek-ai");
  if (fs.existsSync(b)) return b;
  return "";
}

/**
 * 计算当前客户端签名。
 * @param {object} [options] 测试可注入 { resourcesPath, execPath, aiBase, env }
 */
export function computeClientSignature(options = {}) {
  const resources = defaultResourcesPath(options);
  const asarPath = resources ? path.join(resources, "app.asar") : "";
  const appDirPkg = resources ? path.join(resources, "app", "package.json") : "";
  let asarStat = null;
  if (asarPath) {
    try {
      const st = fs.statSync(asarPath);
      if (st.isFile()) asarStat = { size: st.size, mtimeMs: st.mtimeMs };
    } catch { /* 没有 asar */ }
  }
  const asarPkg = asarStat ? readAsarPackage(asarPath) : null;
  const dirPkg = appDirPkg ? readAppPackage(appDirPkg) : null;
  const effective = asarPkg || dirPkg || null;
  const exe = options.execPath || (process.versions.electron ? process.execPath : "");
  const installKey = resources || (exe ? path.dirname(exe) : "");
  const core = {
    v: 1,
    install: String(installKey).replace(/\\/g, "/").toLowerCase(),
    app: effective ? { name: effective.name, version: effective.version, build: effective.build } : null,
  };
  return {
    clientKey: sha256(core.install).slice(0, 16),
    signature: sha256(JSON.stringify(core)),
    installKey: core.install,
    app: effective,
    appDir: dirPkg,
    asar: asarStat ? { present: true, size: asarStat.size, mtimeMs: Math.round(asarStat.mtimeMs), version: asarPkg?.version || "" } : { present: false },
    host: hostVersions(aiBaseFromOptions(options)),
    computedAt: new Date().toISOString(),
  };
}

export function clientStatePath(home) {
  return path.join(String(home || ""), STATE_DIR, STATE_FILE);
}

export function readClientState(home) {
  if (!home) return null;
  const raw = readJson(clientStatePath(home));
  if (!raw || typeof raw !== "object" || !raw.signature) return null;
  return raw;
}

export function writeClientState(home, sig) {
  if (!home || !sig || !sig.signature) return false;
  const fp = clientStatePath(home);
  try {
    fs.mkdirSync(path.dirname(fp), { recursive: true });
    const tmp = `${fp}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(sig, null, 2)}\n`, "utf8");
    fs.renameSync(tmp, fp);
    return true;
  } catch {
    return false;
  }
}

/** 记录当前客户端身份（成功应用、或确认宿主健康时调用）。 */
export function rememberClientState(home, sig = null) {
  try {
    const cur = sig || computeClientSignature();
    // 没有解析到真实 app 身份（例如裸 Node CLI 且没有安装上下文）时不留记录，
    // 否则会用退化签名污染状态，让下一次真实启动误判成更新。
    if (!cur || !cur.signature || !cur.app || !cur.app.version) return false;
    return writeClientState(home, cur);
  } catch {
    return false;
  }
}

/** 有记录且签名不同 = 客户端换版/换包。没有记录不算（首次启动不猜）。 */
export function clientUpdatePending(home, sig = null) {
  const stored = readClientState(home);
  if (!stored || !stored.signature) return false;
  let cur = sig;
  if (!cur) {
    try { cur = computeClientSignature(); } catch { return false; }
  }
  if (!cur || !cur.signature) return false;
  return stored.signature !== cur.signature;
}

export function clientStateDiff(home, sig = null) {
  const stored = readClientState(home);
  let cur = sig;
  if (!cur) {
    try { cur = computeClientSignature(); } catch { cur = null; }
  }
  return {
    stored: stored ? { signature: stored.signature, clientKey: stored.clientKey, app: stored.app || null, computedAt: stored.computedAt || "" } : null,
    current: cur ? { signature: cur.signature, clientKey: cur.clientKey, app: cur.app || null, asar: cur.asar } : null,
    pending: Boolean(stored && cur && stored.signature !== cur.signature),
  };
}
