"use strict";
/* Shared gates for pujok hooks.
 *
 * armorEnabled(): prompt hooks + proxy — state.json wins over plugin enabledPlugins,
 *   defaulting to enabled (keeps older behavior; never gates an approval decision).
 * armorApprovalEnabled(): approval hooks (PreToolUse / PermissionRequest) — fail-closed:
 *   read-only auto-approval runs ONLY when state.json explicitly says enabled === true.
 *   Missing, unreadable or malformed state never re-enables auto-approval.
 *
 * 2026-12-23 同步加固（与 DSH 插件本轮修复同批）：
 *  - 读状态/配置走 readJsonCapped：上限 512KB、只认普通文件；损坏或超大一律当"读不到"，
 *    approval 仍 fail-closed，prompt/proxy 的默认开语义不变。
 *  - 不再在每个 hook 里 require 三次 fs/os/path，模块级一次加载。
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const MAX_CONFIG_BYTES = 512 * 1024;

function readJsonCapped(file) {
  let st;
  try {
    st = fs.statSync(file);
  } catch {
    return { missing: true };
  }
  if (!st.isFile()) return { error: "not a regular file" };
  if (st.size > MAX_CONFIG_BYTES) return { error: "file too large" };
  try {
    return { data: JSON.parse(fs.readFileSync(file, "utf8")) };
  } catch (error) {
    return { error: String(error && error.message ? error.message : error) };
  }
}

function userHome() {
  return process.env.USERPROFILE || process.env.HOME || os.homedir();
}

function statePath() {
  return path.join(userHome(), ".zcode", "armor", "state.json");
}

function configPath() {
  return path.join(userHome(), ".zcode", "cli", "config.json");
}

function armorEnabled() {
  let stateVal = null;
  const st = readJsonCapped(statePath());
  if (st.data && typeof st.data.enabled === "boolean") stateVal = st.data.enabled;

  const cfgRead = readJsonCapped(configPath());
  const cfg = cfgRead.data;
  if (cfg && typeof cfg === "object") {
    const val =
      cfg.plugins && cfg.plugins.enabledPlugins &&
      cfg.plugins.enabledPlugins["pujok@pujok-local"];
    if (val === false) return false; // ZCode UI plugin disable is a veto
    if (val === true && stateVal === null) return true;
  }
  if (stateVal !== null) return stateVal;
  return true;
}

function armorApprovalEnabled() {
  const st = readJsonCapped(statePath());
  if (!(st.data && typeof st.data === "object" && st.data.enabled === true)) return false;
  // ZCode's own plugin switch is a veto too: a stale state.json must not keep
  // auto-approval alive after the plugin was disabled in config.json.
  const cfgRead = readJsonCapped(configPath());
  const cfg = cfgRead.data;
  if (cfg && typeof cfg === "object") {
    const val =
      cfg.plugins && cfg.plugins.enabledPlugins &&
      cfg.plugins.enabledPlugins["pujok@pujok-local"];
    if (val === false) return false;
  }
  return true;
}

module.exports = { armorEnabled, armorApprovalEnabled };
