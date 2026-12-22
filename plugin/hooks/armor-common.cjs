"use strict";
/* Shared gate for zcode-armor hooks: ~/.zcode/armor/state.json wins over enabledPlugins. */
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
    /* default enabled */
  }
  return true;
}
module.exports = { armorEnabled };
