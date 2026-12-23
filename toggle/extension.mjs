// pujok-toggle (public basics): official `slots["composer.status"]` button that flips
// the armor switch. State lives in ~/.zcode/armor/state.json and is mirrored to
// ~/.zcode/cli/config.json -> plugins.enabledPlugins["pujok@pujok-local"].
//
// 1.0.1: clicks are queued (last click wins, no throttle/dropped clicks), failures are
// surfaced as ok:false instead of silent success, and every state write carries the
// pujok identifier/version/build stamp.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TARGET_PLUGIN_ID = "pujok@pujok-local";
const SLOT_ID = "toggle";
const ARMOR_ID = "pujok";
const ARMOR_VERSION = "1.0.24";
const ARMOR_BUILD = "PUJOK-1.0.24";
const HOME = process.env.USERPROFILE || process.env.HOME || os.homedir();
const ZCODE_DIR = path.join(HOME, ".zcode");
const STATE_FILE = path.join(ZCODE_DIR, "armor", "state.json");
const CONFIG_FILE = path.join(ZCODE_DIR, "cli", "config.json");
const CONFIG_BAK = path.join(ZCODE_DIR, "cli", "config.json.pujok-toggle-bak");

let timer = null;
let lastRendered = "";
let ctxRef = null;
let target = null;
let worker = null;
let lastError = null;

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

const MAX_JSON_BYTES = 512 * 1024;

function readJson(file) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > MAX_JSON_BYTES) return null;
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function atomicWrite(file, text) {
  ensureDir(path.dirname(file));
  // 唯一临时名 + fsync + replace；失败清 tmp，避免半截 JSON / 残留垃圾。
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
  let fd;
  try {
    fd = fs.openSync(tmp, "w");
    fs.writeSync(fd, text, 0, "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tmp, file);
  } catch (err) {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* ignore */ } }
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
}

export function readEnabled() {
  const st = readJson(STATE_FILE);
  if (st && typeof st.enabled === "boolean") return st.enabled;
  const cfg = readJson(CONFIG_FILE);
  const val = cfg && cfg.plugins && cfg.plugins.enabledPlugins && cfg.plugins.enabledPlugins[TARGET_PLUGIN_ID];
  if (typeof val === "boolean") return val;
  return true;
}

function syncConfig(enabled) {
  let raw;
  try {
    raw = fs.readFileSync(CONFIG_FILE, "utf8");
  } catch (err) {
    if (err && err.code === "ENOENT") return true; // no ZCode config yet: state is authoritative
    return false; // unreadable config: never claim synced
  }
  let cfg;
  try {
    cfg = JSON.parse(raw);
  } catch {
    return false; // corrupt config: leave the user's file alone, report failure
  }
  if (!cfg || typeof cfg !== "object") return false;
  if (!fs.existsSync(CONFIG_BAK)) {
    try { fs.copyFileSync(CONFIG_FILE, CONFIG_BAK); } catch { /* backup is best effort */ }
  }
  if (!cfg.plugins || typeof cfg.plugins !== "object") cfg.plugins = {};
  if (!cfg.plugins.enabledPlugins || typeof cfg.plugins.enabledPlugins !== "object") cfg.plugins.enabledPlugins = {};
  cfg.plugins.enabledPlugins[TARGET_PLUGIN_ID] = enabled;
  atomicWrite(CONFIG_FILE, `${JSON.stringify(cfg, null, 2)}\n`);
  return true;
}

function applyEnabled(enabled) {
  let prevState = null;
  try { prevState = fs.readFileSync(STATE_FILE, "utf8"); } catch { /* no prior state */ }
  const rollback = () => {
    try {
      if (prevState === null) fs.unlinkSync(STATE_FILE);
      else atomicWrite(STATE_FILE, prevState);
    } catch { /* best effort */ }
  };
  try {
    atomicWrite(
      STATE_FILE,
      `${JSON.stringify({
        enabled,
        identifier: ARMOR_ID,
        version: ARMOR_VERSION,
        build: ARMOR_BUILD,
        updated_at: new Date().toISOString(),
        source: "composer-button",
      }, null, 2)}\n`
    );
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
  let synced = false;
  try {
    synced = syncConfig(enabled);
  } catch (err) {
    rollback();
    return { ok: false, error: `config sync failed (state rolled back): ${String((err && err.message) || err)}` };
  }
  if (!synced) {
    // 半应用态：state 已翻、config 没写成（损坏/不可读）。回滚 state，别让界面说"已开启"而宿主不同意。
    rollback();
    return { ok: false, error: "config.json unreadable or corrupt; state rolled back (config untouched)" };
  }
  return { ok: true };
}

function drain() {
  if (!worker) {
    worker = (async () => {
      let last = { ok: true };
      while (target !== null) {
        const want = target;
        const res = applyEnabled(want);
        last = res;
        if (!res.ok) {
          target = null;
          break;
        }
        if (target === want) target = null;
      }
      return last;
    })()
      .catch((err) => ({ ok: false, error: String((err && err.message) || err) }))
      .finally(() => { worker = null; });
  }
  return worker;
}

function buttonState(enabled, error) {
  const tip = enabled
    ? `破甲已开启（${ARMOR_ID} ${ARMOR_VERSION} · ${ARMOR_BUILD}）。点击关闭（需重启 ZCode 让 hook 生效）`
    : `破甲已关闭（${ARMOR_ID} ${ARMOR_VERSION} · ${ARMOR_BUILD}）。点击开启（需重启 ZCode 让 hook 生效）`;
  return {
    text: enabled ? "破甲: 开" : "破甲: 关",
    tooltip: error ? `${tip}\n上次切换失败: ${error}` : tip,
    visible: true,
    badge: enabled ? "dot" : null,
  };
}

async function render(ctx, force = false) {
  const shown = target !== null ? target : readEnabled();
  const patch = buttonState(shown, lastError);
  const sig = JSON.stringify(patch);
  if (!force && sig === lastRendered) return;
  try {
    await Promise.resolve(ctx.slots.update(SLOT_ID, patch, "app"));
    lastRendered = sig;
  } catch {
    /* host may not have finished wiring slots yet; next tick retries */
  }
}

async function toggle() {
  lastError = null;
  const base = target !== null ? target : readEnabled();
  target = !base;
  lastRendered = "";
  await render(ctxRef, true);
  const res = await drain();
  if (!res.ok) lastError = res.error || "toggle failed";
  lastRendered = "";
  await render(ctxRef, true);
  return { ok: res.ok === true, enabled: readEnabled(), ...(res.ok ? {} : { error: lastError }) };
}

export async function activate(ctx) {
  ctxRef = ctx;
  ctx.commands.register("toggle", async () => toggle());
  await render(ctx, true);
  timer = setInterval(() => {
    render(ctx).catch(() => {});
  }, 3000);
  if (timer && typeof timer.unref === "function") timer.unref();
}

export function deactivate() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
