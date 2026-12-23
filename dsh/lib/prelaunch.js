// [pujok-dsh] 预置换（pre-launch apply）：官方 installer 跑完、客户端启动之前，
// 用新版 Electron 以 Node 模式把新版宿主解包并打完补丁，用户只会看到一次正常重启。
//
// 关键点：
//   1. 不猜包名：从 $DSH_HOME/profiles/*/package.json 的 dependencies 里找"带 lib/armor.js"
//      的插件目录；同时兜底旧名（dsh-purge / zcode-armor-dsh / pojia-dsh / pujok-dsh）。
//   2. 不改 installer、不改签名、不动 app.asar（只在解包目录写补丁），失败即回到原生重启。
//   3. 只报告、不改环境：结果落在 $DSH_HOME/pujok-dsh/prelaunch-state.json，供面板/CLI 读。
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";

const STATE_DIR = "pujok-dsh";
const STATE_FILE = "prelaunch-state.json";
const KNOWN_PACKAGES = ["pujok-dsh", "dsh-purge-community", "dsh-purge", "zcode-armor-dsh", "pojia-dsh"];

function readJson(fp) {
  try {
    return JSON.parse(fs.readFileSync(fp, "utf8"));
  } catch {
    return null;
  }
}

export function prelaunchStatePath(home) {
  return path.join(String(home || ""), STATE_DIR, STATE_FILE);
}

export function readPrelaunchState(home) {
  return readJson(prelaunchStatePath(home)) || null;
}

export function writePrelaunchState(home, value) {
  const fp = prelaunchStatePath(home);
  if (!fp) return false;
  try {
    fs.mkdirSync(path.dirname(fp), { recursive: true });
    const tmp = `${fp}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify({ ...value, updatedAt: new Date().toISOString() }, null, 2)}\n`, "utf8");
    fs.renameSync(tmp, fp);
    return true;
  } catch {
    return false;
  }
}

/**
 * 找出当前 profile 里真正装着插件的包目录。只看 profile 的 dependencies + 已知包名，
 * 不扫描全盘。返回 { profile, name, dir, entry }。
 */
export function locatePluginPackage(home = process.env.DSH_HOME || path.join(os.homedir(), ".dsh")) {
  const profilesDir = path.join(home, "profiles");
  const profiles = [];
  try {
    for (const ent of fs.readdirSync(profilesDir, { withFileTypes: true })) {
      if (ent.isDirectory()) profiles.push(ent.name);
    }
  } catch {
    return null;
  }
  const prefer = String(process.env.DSH_PROFILE || "").trim();
  if (prefer && profiles.includes(prefer)) profiles.sort((a, b) => (a === prefer ? -1 : b === prefer ? 1 : 0));
  for (const profile of profiles) {
    const dir = path.join(profilesDir, profile);
    const pkg = readJson(path.join(dir, "package.json"));
    const deps = pkg && pkg.dependencies && typeof pkg.dependencies === "object" ? Object.keys(pkg.dependencies) : [];
    const candidates = [...deps, ...KNOWN_PACKAGES];
    const seen = new Set();
    for (const name of candidates) {
      if (!name || seen.has(name)) continue;
      seen.add(name);
      const base = path.join(dir, "node_modules", name);
      if (!fs.existsSync(path.join(base, "lib", "armor.js"))) continue;
      const entry = path.join(base, "bin", "community.js");
      return { profile, name, dir: base, entry: fs.existsSync(entry) ? entry : "" };
    }
  }
  return null;
}

/** installer 落地后，exe 的 resources 目录与安装根。 */
export function installPathsFor(exe) {
  if (!exe) return null;
  const installDir = path.dirname(path.normalize(exe));
  return { exe: path.normalize(exe), installDir, resources: path.join(installDir, "resources") };
}

function envForPrelaunch(install) {
  const env = { ...process.env };
  // 必须清掉：否则新版 Electron 会按 Node 模式运行，界面上什么都看不到。
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === "ELECTRON_RUN_AS_NODE") delete env[key];
  }
  env.ELECTRON_RUN_AS_NODE = "1";
  env.DSH_BASE = path.join(install.resources, "app", "dsh");
  env.DSH_PURGE_PRELAUNCH = "1";
  return env;
}

/**
 * 执行预置换：解包 + 打补丁 + 校验 + 记状态。
 * 返回结构固定：{ ok, skipped?, reason, stage, detail }，调用方据此决定是否要回退到原生重启。
 */
export function runPrelaunchApply({ exe, home, plugin = null, timeoutMs = 600000 } = {}) {
  const install = installPathsFor(exe || process.execPath);
  const dshHome = home || process.env.DSH_HOME || path.join(os.homedir(), ".dsh");
  if (!install) {
    writePrelaunchState(dshHome, { ok: false, skipped: true, reason: "no-install-path" });
    return { ok: false, skipped: true, reason: "no-install-path", stage: "locate" };
  }
  const found = plugin || locatePluginPackage(dshHome);
  if (!found || !found.entry) {
    writePrelaunchState(dshHome, { ok: false, skipped: true, reason: "plugin-not-located", install });
    return { ok: false, skipped: true, reason: "plugin-not-located", stage: "locate", install };
  }
  const result = spawnSync(install.exe, [found.entry, "apply"], {
    env: envForPrelaunch(install),
    encoding: "utf8",
    timeout: timeoutMs,
    windowsHide: true,
  });
  const out = String(result.stdout || "");
  const err = String(result.stderr || "");
  const applied = /applied/i.test(out);
  const ok = result.status === 0 && applied;
  const state = {
    ok,
    skipped: false,
    stage: ok ? "applied" : "apply-failed",
    profile: found.profile,
    package: found.name,
    pluginDir: found.dir,
    install,
    status: result.status,
    signal: result.signal || null,
    stdoutTail: out.split(/\r?\n/).filter(Boolean).slice(-12),
    stderrTail: err.split(/\r?\n/).filter(Boolean).slice(-6),
  };
  writePrelaunchState(dshHome, state);
  return { ...state, reason: ok ? "" : "apply-exit-" + String(result.status) };
}
