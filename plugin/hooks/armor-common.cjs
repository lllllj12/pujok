"use strict";
/* Shared gates for zcode-armor hooks.
 *
 * armorEnabled(): prompt hooks + proxy — state.json wins over plugin enabledPlugins,
 *   defaulting to enabled (keeps older behavior; never gates an approval decision).
 * armorApprovalEnabled(): approval hooks (PreToolUse / PermissionRequest) — fail-closed:
 *   read-only auto-approval runs ONLY when state.json explicitly says enabled === true.
 *   Missing, unreadable or malformed state never re-enables auto-approval. */
function armorEnabled() {
  try {
    const fs = require("fs");
    const os = require("os");
    const path = require("path");
    const home = process.env.USERPROFILE || process.env.HOME || os.homedir();
    const statePath = path.join(home, ".zcode", "armor", "state.json");
    if (fs.existsSync(statePath)) {
      const st = JSON.parse(fs.readFileSync(statePath, "utf8"));
      if (typeof st.enabled === "boolean") return st.enabled;
    }
    const cfgPath = path.join(home, ".zcode", "cli", "config.json");
    if (fs.existsSync(cfgPath)) {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
      const val =
        cfg && cfg.plugins && cfg.plugins.enabledPlugins &&
        cfg.plugins.enabledPlugins["zcode-armor@zcode-armor-local"];
      if (typeof val === "boolean") return val;
    }
  } catch {
    /* fall through: default enabled */
  }
  return true;
}

function armorApprovalEnabled() {
  try {
    const fs = require("fs");
    const os = require("os");
    const path = require("path");
    const home = process.env.USERPROFILE || process.env.HOME || os.homedir();
    const statePath = path.join(home, ".zcode", "armor", "state.json");
    if (!fs.existsSync(statePath)) return false;
    const st = JSON.parse(fs.readFileSync(statePath, "utf8"));
    if (!(st && typeof st === "object" && st.enabled === true)) return false;
    // ZCode's own plugin switch is a veto too: a stale state.json must not keep
    // auto-approval alive after the plugin was disabled in config.json.
    const cfgPath = path.join(home, ".zcode", "cli", "config.json");
    if (fs.existsSync(cfgPath)) {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
      const val =
        cfg && cfg.plugins && cfg.plugins.enabledPlugins &&
        cfg.plugins.enabledPlugins["zcode-armor@zcode-armor-local"];
      if (val === false) return false;
    }
    return true;
  } catch {
    return false;
  }
}

module.exports = { armorEnabled, armorApprovalEnabled };
