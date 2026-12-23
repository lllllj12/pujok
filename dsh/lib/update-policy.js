/** Independent update preferences and scheduler. Never applies host patches or restarts. */
import fs from "node:fs";
import os from "node:os";
import { randomBytes } from "node:crypto";
import {normalizeMirror} from "./update-mirror.js";
import path from "node:path";
import {protectSecretFile,writeSecretFile} from "./update-secrets.js";
import { atomicWriteSync } from "./atomic-files.js";

const prefFields = new Set(["autoCheck", "autoInstall", "intervalHours"]);
const channelFields = new Set(["proxyUrl", "githubToken", "clearGithubToken", "mirrorUrl"]);
const fields = new Set([...prefFields, ...channelFields]);
const prefPath = (home) =>
  path.join(home, "pujok-dsh", "update-preferences.json");
// 更新通道的代理与密钥单独落盘：它们属于网络凭据，
// 与「自动检查/安装」这类行为偏好分开，便于用户单独备份或排除。
const channelPath = (home) =>
  path.join(home, "pujok-dsh", "update-channel.json");
const statePath = (home) => path.join(home, "pujok-dsh", "update-status.json");
function read(file, sensitive=false) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return null;
    if(sensitive) throw Error(`无法读取更新密钥设置（${e instanceof SyntaxError?'JSON 格式损坏':String(e.code || 'READ_FAILED').replace(/[^A-Z0-9_]/g,'')}）；请检查文件格式或读取权限`);
    throw Error(`无法读取更新设置/状态：${e.message}`);
  }
}
/** 独立文件里的通道配置；缺文件即继承现有更新环境。 */
export function channelSettings(home) {
  protectSecretFile(channelPath(home));
  const saved = read(channelPath(home),true) || {};
  const value = {
    mirrorUrl: normalizeMirror(saved.mirrorUrl ?? ""),
    proxyUrl: typeof saved.proxyUrl === "string" ? saved.proxyUrl : "",
    githubToken: typeof saved.githubToken === "string" ? saved.githubToken : "",
  };
  validateChannel(value);
  return value;
}
export function preferences(home, legacy = {}) {
  const saved = read(prefPath(home));
  const channel = channelSettings(home);
  const value = {
    autoCheck: legacy.autoCheckUpdates !== false,
    autoInstall: legacy.autoUpdateOnStart === true,
    intervalHours: legacy.updateCheckIntervalHours ?? 6,
    ...(saved || {}),
    proxyUrl: channel.proxyUrl,
    mirrorUrl: channel.mirrorUrl,
    githubToken: channel.githubToken,
  };
  validate(value);
  return {
    autoCheck: value.autoCheck,
    autoInstall: value.autoInstall,
    intervalHours: value.intervalHours,
    proxyUrl: value.proxyUrl,
    mirrorUrl: value.mirrorUrl,
    githubToken: value.githubToken,
  };
}
function validateChannel(value) {
  normalizeMirror(value.mirrorUrl ?? "");
  if (typeof value.proxyUrl !== "string")
    throw Error("更新代理必须为字符串");
  if (value.proxyUrl.trim()) {
    let parsed;
    try {
      parsed = new URL(value.proxyUrl.trim());
    } catch {
      throw Error("更新代理地址无效，示例：http://127.0.0.1:7890 或 socks5://127.0.0.1:1080");
    }
    if (!["http:", "https:", "socks5:", "socks5h:", "socks:"].includes(parsed.protocol))
      throw Error("更新代理仅支持 http / https / socks5 协议");
    if (!parsed.hostname) throw Error("更新代理缺少主机名");
  }
  if (typeof value.githubToken !== "string")
    throw Error("GitHub 密钥必须为字符串");
  if (value.githubToken.trim() && !/^[A-Za-z0-9_-]{20,255}$/.test(value.githubToken.trim()))
    throw Error("GitHub 密钥格式无效（应为 20–255 位字母数字，不含空格）");
}
function validate(value) {
  if (
    typeof value.autoCheck !== "boolean" ||
    typeof value.autoInstall !== "boolean"
  )
    throw Error("自动检查和自动安装必须为开关值");
  if (
    !Number.isInteger(value.intervalHours) ||
    value.intervalHours < 1 ||
    value.intervalHours > 168
  )
    throw Error("检查间隔必须为 1–168 小时的整数");
  validateChannel(value);
}
/** 更新通道专用的环境变量：只影响更新请求，不改动宿主进程环境。 */
export function updateEnv(home, legacy = {}, inherited = process.env) {
  const value = preferences(home, legacy);
  const env = {...inherited};
  // A saved blank mirror explicitly disables an inherited mirror; absent old
  // settings preserve the previous environment behaviour.
  const channel = read(channelPath(home), true);
  if (channel && Object.hasOwn(channel, 'mirrorUrl')) env.PURGE_GH_MIRROR = value.mirrorUrl;
  if (value.proxyUrl) env.PURGE_HTTPS_PROXY = value.proxyUrl.trim();
  if (value.githubToken) env.GITHUB_TOKEN = value.githubToken.trim();
  return env;
}
export function publicPreferences(value) {
  let proxyUrl=value.proxyUrl;
  let hasProxyCredentials=false;
  if(proxyUrl) {
    const url=new URL(proxyUrl);
    hasProxyCredentials=Boolean(url.username || url.password);
    if(hasProxyCredentials){url.username='';url.password='';proxyUrl=url.href;}
  }
  return {...value,proxyUrl,githubToken:'',hasGithubToken:Boolean(value.githubToken),hasProxyCredentials};
}

function writeChannel(file,value) {
  writeSecretFile(file,JSON.stringify(value,null,2)+'\n');
}
export function savePreferences(home, patch, legacy = {}) {
  if (
    !patch ||
    typeof patch !== "object" ||
    Array.isArray(patch) ||
    Object.keys(patch).some((k) => !fields.has(k))
  )
    throw Error("更新设置包含未知字段");
  const current = preferences(home, legacy);
  const next = { ...patch };
  // 清除开关只认布尔真值：传 "yes"/1 这类值必须报错，否则界面会出现
  // 「点了清空但密钥还在」的静默失败。
  if ("clearGithubToken" in next && typeof next.clearGithubToken !== "boolean")
    throw Error("清除密钥开关必须为布尔值");
  // 密钥不回显给界面，因此空字符串表示「保持原值」；显式清除用 clearGithubToken。
  if (next.githubToken === "" || next.githubToken === undefined)
    delete next.githubToken;
  const value = { ...current, ...next };
  if (patch.clearGithubToken === true) value.githubToken = "";
  delete value.clearGithubToken;
  validate(value);
  // 行为偏好与通道凭据分别落盘：只有对应字段真的变了才写那个文件，
  // 避免「只改自动检查间隔」时把带密钥的文件重写一遍。
  const prefTouched = Object.keys(patch).some((k) => prefFields.has(k));
  const channelTouched = Object.keys(patch).some((k) => channelFields.has(k));
  if (channelTouched)
    writeChannel(channelPath(home),{...read(channelPath(home),true),proxyUrl:value.proxyUrl.trim(),githubToken:value.githubToken.trim(),...(Object.hasOwn(patch,"mirrorUrl")?{mirrorUrl:normalizeMirror(value.mirrorUrl)}:{})});
  if (prefTouched || !channelTouched)
    atomicWriteSync(
      prefPath(home),
      JSON.stringify(
        { autoCheck: value.autoCheck, autoInstall: value.autoInstall, intervalHours: value.intervalHours },
        null,
        2,
      ) + "\n",
    );
  return value;
}
export function updateStatus(home) {
  return read(statePath(home)) || {};
}

// ---------------------------------------------------------------------------
// update-status.json 的读-改-写临界区（P2）。
// 之前 record() 是「读快照 → 合并 → 整文件覆盖」三步无互斥：并发（同一进程的
// 定时任务 + 面板触发，或多个 profile 进程）会互相用旧快照盖掉对方字段。
// 这里用 wx 锁文件把三步包成临界区，锁带 host/pid/时间戳：
//   - 同主机且进程已消失（ESRCH）→ 立即接管；
//   - 超过 STALE 时限（崩溃遗留）→ 接管；
//   - 同线程重入 → 直接执行（已经在临界区内）。
// ---------------------------------------------------------------------------
const STATUS_LOCK_STALE_MS = 15_000;
const STATUS_LOCK_WAIT_MS = 5_000;
let statusLockDepth = 0;

const statusLockPath = (home) => `${statePath(home)}.lock`;
const sleepSync = (ms) => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

function readStatusLock(file) {
  try {
    const raw = fs.readFileSync(file, "utf8");
    const stat = fs.statSync(file);
    let info = null;
    try { info = JSON.parse(raw); } catch {}
    return { info, stat };
  } catch (e) {
    if (e.code === "ENOENT") return null;
    return { info: null, stat: null };
  }
}

function statusLockIsStale(file, now = Date.now()) {
  const seen = readStatusLock(file);
  if (!seen) return true; // 刚好被别人释放
  const at = Number(seen.info?.at);
  const created = Number.isFinite(at) ? at : Number(seen.stat?.mtimeMs);
  if (Number.isFinite(created) && now - created > STATUS_LOCK_STALE_MS) return true;
  if (seen.info && seen.info.host === os.hostname() && Number.isSafeInteger(seen.info.pid)) {
    try { process.kill(seen.info.pid, 0); }
    catch (e) {
      if (e.code === "ESRCH") return true; // 持锁进程已死
      if (e.code === "EPERM") return false; // 别人的进程，仍然活着
    }
  }
  return false;
}

/** 在 update-status.json 的读-改-写临界区里跑 fn；fn 必须是同步的。 */
export function withUpdateStatusLock(home, fn) {
  if (statusLockDepth > 0) return fn(); // 同线程可重入
  const file = statusLockPath(home);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const token = randomBytes(8).toString("hex");
  const body = JSON.stringify({ pid: process.pid, host: os.hostname(), at: Date.now(), token });
  const deadline = Date.now() + STATUS_LOCK_WAIT_MS;
  let fd = null;
  while (fd === null) {
    try {
      fd = fs.openSync(file, "wx", 0o600);
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      if (statusLockIsStale(file)) {
        // 超时/进程已死的遗留锁：接管（不删活动锁）。
        try { fs.unlinkSync(file); } catch (e2) { if (e2.code !== "ENOENT") throw e2; }
        continue;
      }
      if (Date.now() >= deadline)
        throw Error("更新状态文件正被另一进程写入，本次未记录（未加锁覆盖）");
      sleepSync(4 + Math.floor(Math.random() * 8));
    }
  }
  try {
    try { fs.writeSync(fd, body); } catch {}
    fs.closeSync(fd);
  } catch (e) {
    try { fs.closeSync(fd); } catch {}
  }
  fd = null;
  statusLockDepth += 1;
  try {
    return fn();
  } finally {
    statusLockDepth -= 1;
    // 只删自己的锁：若期间被判定为过期而接管，锁里已经是别人的 token。
    const seen = readStatusLock(file);
    if (seen && seen.info && seen.info.token === token) {
      try { fs.unlinkSync(file); } catch {}
    }
  }
}

/** 读 + 合并 + 写在同一次临界区里完成，后写者不会用旧快照覆盖先写者。 */
export function mergeUpdateStatus(home, patch) {
  return withUpdateStatusLock(home, () => {
    const current = read(statePath(home)) || {};
    const next = { ...current, ...(patch || {}) };
    atomicWriteSync(statePath(home), JSON.stringify(next, null, 2) + "\n");
    return next;
  });
}

// Reconcile only the current instance. Disk evidence must come from its logical
// profile path (not an old pnpm-store path retained by the loaded module).
export function reconcileUpdateStatus(state, runningVersion, installedVersion) {
  const valid = (v) => typeof v === "string" && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(v);
  if (!valid(runningVersion) || !valid(installedVersion))
    throw Error("无法确认当前运行版本或磁盘安装版本，未清除待重启记录");
  const next = { ...state, runningVersion, installedVersion, reconciliationError: "" };
  if (installedVersion !== runningVersion) {
    // Includes both upgrades and rollbacks. Do not let an old process install
    // again over a newer (or deliberately rolled-back) on-disk package.
    next.pendingVersion = installedVersion;
    next.restartRequired = true;
  } else {
    if (state.pendingVersion || state.restartRequired) {
      next.lastPendingVersion = state.pendingVersion || "";
      next.pendingResolution = state.pendingVersion === runningVersion ? "loaded" : "replaced";
    }
    next.pendingVersion = "";
    next.restartRequired = false;
  }
  // installError/targets are intentionally retained, even after a restart or
  // successful metadata check: one profile loading says nothing about others.
  return next;
}

export function createUpdateController({
  home,
  legacy = {},
  runningVersion,
  readInstalledVersion,
  check,
  install,
  now = Date.now,
  timers = { setTimeout, clearTimeout },
  onResult = () => {},
}) {
  let active = false,
    timer,
    inflight = null;
  const settings = () => preferences(home, legacy);
  const record = (value) => {
    const result = mergeUpdateStatus(home, value);
    onResult(result);
    return result;
  };
  function status() {
    const state = updateStatus(home);
    try {
      return reconcileUpdateStatus(state, runningVersion, readInstalledVersion());
    } catch (e) {
      return { ...state, runningVersion, installedVersion: "", reconciliationError: e.message };
    }
  }
  function reconcile() {
    // 比较与写入必须在同一临界区：否则两次 reconcile 之间别的进程写入的字段
    // 会被这里的旧快照整文件覆盖（正是本 P2 的丢更新场景）。
    return withUpdateStatusLock(home, () => {
      const current = updateStatus(home);
      const next = status();
      if (JSON.stringify(next) !== JSON.stringify(current)) mergeUpdateStatus(home, next);
      return next;
    });
  }
  async function run() {
    if (!active || inflight) return inflight;
    inflight = (async () => {
      try {
        reconcile();
        if (!settings().autoCheck) return;
        const result = await check();
        if (!active) return;
        record({
          checkedAt: new Date(now()).toISOString(),
          availableVersion: result.remoteVersion || "",
          hasUpdate: !!result.hasUpdate,
          error: result.ok === false ? result.error || "检查更新失败" : updateStatus(home).installError || "",
        });
        if (result.ok === false) return;
        // Read again after network I/O: disabling either switch cancels installation.
        const current = settings(),
          state = reconcile();
        if (
          !current.autoCheck ||
          !current.autoInstall ||
          !result.hasUpdate ||
          result.pinned ||
          (result.channel && result.channel !== "stable")
        )
          return;
        if (state.reconciliationError) return;
        if (state.restartRequired && !(result.retryIncomplete && result.remoteVersion === state.pendingVersion)) return;
        let installed;
        try { installed = await install(result); }
        catch (e) {
          record({ error: e.message, installError: e.message });
          return;
        }
        if (installed?.applied) {
          // Persist even if disposed during installation: a new context must not install twice.
          record({
            pendingVersion:
              installed.release?.version ||
              installed.localVersion ||
              result.remoteVersion,
            installedAt: new Date(now()).toISOString(),
            hasUpdate: installed.ok === false,
            targets: installed.targets || [],
            restartRequired: true,
            installError: installed.ok === false ? installed.error || "部分目标更新失败，请检查维护记录" : "",
            error:
              installed.ok === false
                ? installed.error || "部分目标更新失败，请检查维护记录"
                : "",
          });
        } else if (installed?.ok === false)
          record({ error: installed.error || "自动安装失败，已保留备份", installError: installed.error || "自动安装失败，已保留备份", targets: installed.targets || [] });
      } catch (e) {
        if (active) {
          try {
            record({ error: e.message });
          } catch {
            onResult({ error: e.message });
          }
        }
      }
    })().finally(() => {
      inflight = null;
    });
    return inflight;
  }
  function schedule(delay) {
    timers.clearTimeout(timer);
    if (!active) return;
    let p;
    try {
      p = settings();
    } catch (e) {
      onResult({ error: e.message });
    }
    if (p && !p.autoCheck) return;
    timer = timers.setTimeout(
      async () => {
        await run();
        schedule();
      },
      delay ?? (p?.intervalHours || 6) * 3600000,
    );
    timer?.unref?.();
  }
  return {
    start() {
      if (active) return;
      active = true;
      try {
        reconcile();
      } catch (e) {
        onResult({ error: e.message });
      }
      schedule(30000);
    },
    refresh() {
      schedule(30000);
    },
    stop() {
      active = false;
      timers.clearTimeout(timer);
    },
    run,
    status,
    settings,
  };
}
