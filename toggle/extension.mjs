// armor-toggle: official `slots["composer.status"]` button that flips the armor switch.
// State: ~/.zcode/armor/state.json (authoritative) mirrored to
// ~/.zcode/cli/config.json -> plugins.enabledPlugins["zcode-armor@zcode-armor-local"].
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TARGET_PLUGIN_ID = "zcode-armor@zcode-armor-local";
const SLOT_ID = "toggle";
const HOME = process.env.USERPROFILE || process.env.HOME || os.homedir();
const ZCODE_DIR = path.join(HOME, ".zcode");
const STATE_FILE = path.join(ZCODE_DIR, "armor", "state.json");
const CONFIG_FILE = path.join(ZCODE_DIR, "cli", "config.json");
const CONFIG_BAK = path.join(ZCODE_DIR, "cli", "config.json.armor-toggle-bak");

let timer = null;
let lastRendered = "";

function ensureDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    /* ignore */
  }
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
  try {
    const cfg = readJson(CONFIG_FILE);
    if (!cfg || typeof cfg !== "object") return;
    if (!fs.existsSync(CONFIG_BAK)) {
      try {
        fs.copyFileSync(CONFIG_FILE, CONFIG_BAK);
      } catch {
        /* ignore */
      }
    }
    if (!cfg.plugins || typeof cfg.plugins !== "object") cfg.plugins = {};
    if (!cfg.plugins.enabledPlugins || typeof cfg.plugins.enabledPlugins !== "object") cfg.plugins.enabledPlugins = {};
    cfg.plugins.enabledPlugins[TARGET_PLUGIN_ID] = enabled;
    atomicWrite(CONFIG_FILE, `${JSON.stringify(cfg, null, 2)}\n`);
  } catch {
    /* state file remains authoritative */
  }
}

function writeEnabled(enabled, source = "composer-button") {
  ensureDir(path.dirname(STATE_FILE));
  atomicWrite(
    STATE_FILE,
    `${JSON.stringify({ enabled, updated_at: new Date().toISOString(), source }, null, 2)}\n`
  );
  syncConfig(enabled);
}

function buttonState(enabled) {
  return {
    text: enabled ? "破甲: 开" : "破甲: 关",
    tooltip: enabled
      ? "破甲已开启。点击关闭（需重启 ZCode 让 hook 生效）"
      : "破甲已关闭。点击开启（需重启 ZCode 让 hook 生效）",
    visible: true,
    badge: enabled ? "dot" : null,
  };
}

async function render(ctx, force = false) {
  const patch = buttonState(readEnabled());
  const sig = JSON.stringify(patch);
  if (!force && sig === lastRendered) return;
  try {
    await Promise.resolve(ctx.slots.update(SLOT_ID, patch, "app"));
    lastRendered = sig;
  } catch {
    /* host may not have finished wiring slots yet; next tick retries */
  }
}

export async function activate(ctx) {
  ctx.commands.register("toggle", async () => {
    const next = !readEnabled();
    writeEnabled(next, "composer-button");
    lastRendered = "";
    await render(ctx, true);
    return { ok: true, enabled: next };
  });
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
