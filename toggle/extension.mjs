// armor-toggle (public basics): official `slots["composer.status"]` button that flips
// the armor switch. State lives in ~/.zcode/armor/state.json and is mirrored to
// ~/.zcode/cli/config.json -> plugins.enabledPlugins["zcode-armor@zcode-armor-local"].
//
// 1.0.1: clicks are queued (last click wins, no throttle/dropped clicks), failures are
// surfaced as ok:false instead of silent success, and every state write carries the
// zcode-armor identifier/version/build stamp.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TARGET_PLUGIN_ID = "zcode-armor@zcode-armor-local";
const SLOT_ID = "toggle";
const ARMOR_ID = "zcode-armor";
const ARMOR_VERSION = "1.0.21";
const ARMOR_BUILD = "ZARMOR-1.0.21";
const HOME = process.env.USERPROFILE || process.env.HOME || os.homedir();
const ZCODE_DIR = path.join(HOME, ".zcode");
const STATE_FILE = path.join(ZCODE_DIR, "armor", "state.json");
const CONFIG_FILE = path.join(ZCODE_DIR, "cli", "config.json");
const CONFIG_BAK = path.join(ZCODE_DIR, "cli", "config.json.armor-toggle-bak");

let timer = null;
let lastRendered = "";
let ctxRef = null;
let target = null;
let worker = null;
let lastError = null;

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function atomicWrite(file, text) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, text, "utf8");
  fs.renameSync(tmp, file);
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
  const cfg = readJson(CONFIG_FILE);
  if (!cfg || typeof cfg !== "object") return true; // no ZCode config yet: state is authoritative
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
  try {
    syncConfig(enabled);
  } catch (err) {
    return { ok: false, error: `state saved but config sync failed: ${String((err && err.message) || err)}` };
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
