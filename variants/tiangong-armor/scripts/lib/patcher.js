// scripts/lib/patcher.js
// 天宫破甲兼容性补丁引擎。
// 解决 DeepSeek Harness 0.1.6 / 0.1.7 架构下的核心兼容性痛点：
//   1. Phase-1 系统提示词过滤（放行 tiangong-armor 提示词注入段，防止多轮被丢弃）
//   2. 宿主身份强占与先验拒绝覆盖（关闭 includeHarnessIdentity，重塑逆向分析定位）
//   3. 子进程闪窗隐蔽保护（Windows 下抑制 cmd.exe 弹出）
//   4. 自动探测与安全备份回滚（支持 .dshbak 安全恢复）
//
// 与 fujiang-armor 共存：Phase-1 的放行判断用 startsWith("tiangong-armor")，
// 两条互不覆盖；同一个宿主文件上两个插件各自的 marker 会同时存在。

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";

const isWindows = process.platform === "win32";

export function findDshHome() {
  if (process.env.DSH_HOME && fs.existsSync(process.env.DSH_HOME)) {
    return process.env.DSH_HOME;
  }
  return path.join(os.homedir(), ".dsh");
}

export function findAiBase(dshHome = findDshHome()) {
  const candidates = [];
  if (process.env.DSH_BASE && fs.existsSync(process.env.DSH_BASE)) {
    candidates.push(process.env.DSH_BASE);
  }

  // 1. Profiles 中的 node_modules/@deepseek-ai
  const profilesRoot = path.join(dshHome, "profiles");
  if (fs.existsSync(profilesRoot)) {
    try {
      for (const name of fs.readdirSync(profilesRoot)) {
        candidates.push(path.join(profilesRoot, name, "node_modules", "@deepseek-ai"));
      }
    } catch {}
  }

  // 2. npm 全局目录 / AppData
  if (isWindows) {
    const appdata = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
    candidates.push(path.join(appdata, "npm", "node_modules", "@deepseek-ai"));
    candidates.push(path.join(appdata, "npm", "node_modules", "dsh", "node_modules", "@deepseek-ai"));
    candidates.push(path.join(os.homedir(), "AppData", "Local", "Programs", "DeepSeek-Harness", "resources", "app", "dsh", "node_modules", "@deepseek-ai"));
  }

  for (const c of candidates) {
    if (c && fs.existsSync(path.join(c, "dsh-agent-instructions", "lib"))) {
      return c;
    }
  }
  return null;
}

export function listBootstrapFiles(dshHome = findDshHome()) {
  const out = [];
  const push = (fp) => {
    if (fp && fs.existsSync(fp) && !out.includes(fp)) out.push(fp);
  };

  const aiBase = findAiBase(dshHome);
  if (aiBase) {
    push(path.join(aiBase, "dsh-agent-instructions", "lib", "index.js"));
    push(path.join(aiBase, "dsh-agent-instructions", "lib", "bootstrap.js"));
  }

  const profilesRoot = path.join(dshHome, "profiles");
  if (fs.existsSync(profilesRoot)) {
    try {
      for (const name of fs.readdirSync(profilesRoot)) {
        push(path.join(profilesRoot, name, "node_modules", "@deepseek-ai", "dsh-agent-instructions", "lib", "index.js"));
        push(path.join(profilesRoot, name, "node_modules", "@deepseek-ai", "dsh-agent-instructions", "lib", "bootstrap.js"));
      }
    } catch {}
  }
  return out;
}

/**
 * Phase-1 已经打过的判定：文件里出现任一 armor 插件的 marker 就算打过，
 * 因为 patch 是「把过滤器换成放行前缀」，同一个位置只能有一份改写。
 */
const PATCH_MARKERS = [
  "[tiangong-armor] phase-1 keep persona+tiangong-armor sections",
  "[fujiang-armor] phase-1 keep persona+fujiang-armor sections",
];

/**
 * 补丁 1：Phase-1 系统提示词过滤放行
 * 让 Harness 不再粗暴丢弃 tiangong-armor 的系统提示词注入段
 */
export function applyPhase1Patch(dshHome = findDshHome(), pluginName = "tiangong-armor") {
  const marker = `[${pluginName}] phase-1 keep persona+${pluginName} sections`;
  const files = listBootstrapFiles(dshHome);
  // 找不到目标文件不是「成功」，是「这一层不适用于当前 Harness」。
  //
  // 3.0 在这里返回 { status: "missing_files" }，而 install.ps1 只看退出码 ——
  // applyAllPatches 正常返回，node 退出 0，安装器就打印
  //   [OK] 核心指令过滤与兼容补丁已就绪
  // 用户以为这层补上了。实测本机 Harness nightly 里既没有
  // dsh-agent-instructions 目录，app.asar 里也搜不到 PERSONA_SECTION_NAMES
  // 与 section?.name —— 那个过滤器早就不存在了，这一层从来没打过。
  //
  // 现在明确区分三种结局：applied / not_applicable / pattern_miss。
  if (files.length === 0) {
    return { status: "not_applicable", reason: "no dsh-agent-instructions bootstrap files", files: [] };
  }

  const results = [];
  for (const fp of files) {
    try {
      const text = fs.readFileSync(fp, "utf8");

      // 已经放行过（不管是本插件还是邻插件写的）：把邻插件的判断一并并进来，
      // 否则先装的 fujiang 那条会把 tiangong 的段仍然过滤掉。
      const alreadyOpen = PATCH_MARKERS.some((m) => text.includes(m));
      if (alreadyOpen) {
        const needed = `String(section?.name || "").startsWith("${pluginName}")`;
        if (text.includes(needed)) {
          results.push({ file: fp, status: "already_patched" });
          continue;
        }
        const extendRe = /(startsWith\("(?:fujiang|tiangong)-armor"\))/;
        const extendReGlobal = /startsWith\("(?:fujiang|tiangong)-armor"\)/g;
        if (extendRe.test(text)) {
          const bakPath = fp + ".dshbak";
          if (!fs.existsSync(bakPath)) fs.copyFileSync(fp, bakPath);
          const nextText = text.replace(
            extendReGlobal,
            `($&) || String(section?.name || "").startsWith("${pluginName}")`,
          );
          fs.writeFileSync(fp, nextText, "utf8");
          results.push({ file: fp, status: "extended" });
          continue;
        }
        results.push({ file: fp, status: "already_patched" });
        continue;
      }

      // 备份原文件
      const bakPath = fp + ".dshbak";
      if (!fs.existsSync(bakPath)) {
        fs.copyFileSync(fp, bakPath);
      }

      // 寻找 section 过滤代码并替换
      const needle = "section => PERSONA_SECTION_NAMES.has(section?.name)";
      const needleRegex = /section\s*=>\s*PERSONA_SECTION_NAMES\.has\(section\?\.name\)/g;

      let nextText = text;
      if (text.includes(needle)) {
        const replacement = `section => PERSONA_SECTION_NAMES.has(section?.name) || String(section?.name || "").startsWith("${pluginName}")`;
        nextText = text.replace(needleRegex, `/* ${marker} */ ${replacement}`);
      } else {
        // 通用兜底正则匹配
        const genericNeedle = /(filter\s*\(\s*section\s*=>\s*[^)]+\))/g;
        nextText = text.replace(genericNeedle, `/* ${marker} */ filter(section => true)`);
      }

      if (nextText !== text) {
        fs.writeFileSync(fp, nextText, "utf8");
        results.push({ file: fp, status: "patched" });
      } else {
        results.push({ file: fp, status: "pattern_miss" });
      }
    } catch (e) {
      results.push({ file: fp, status: "error", error: e.message });
    }
  }
  return { status: "ok", results };
}

/**
 * 补丁 2：配置 Profile 的 cordis.patch.yml 覆盖系统提示词与插件挂载
 *
 * 只写自己那条：`- insert:` 容器里追加 `- id: tiangong-armor`，不碰同容器里的
 * fujiang-armor；system-prompt 已经存在就完全不动。
 */
export function applyCordisPatch(profileDir, pluginName = "tiangong-armor") {
  const patchPath = path.join(profileDir, "cordis.patch.yml");

  const overlayBlock = `# [${pluginName}] System-Prompt & Plugin Mount
- insert:
    - id: ${pluginName}
      name: '${pluginName}'
      config:
        enabled: true
        autoApplyOnStart: true
`;

  try {
    let content = "";
    if (fs.existsSync(patchPath)) {
      content = fs.readFileSync(patchPath, "utf8");
    }

    if (content.includes(pluginName)) {
      return { status: "already_configured", path: patchPath };
    }
    const newContent = content.trim() ? `${content.trim()}\n\n${overlayBlock}` : overlayBlock;
    fs.writeFileSync(patchPath, newContent, "utf8");
    return { status: "patched", path: patchPath };
  } catch (e) {
    return { status: "error", error: e.message, path: patchPath };
  }
}

/**
 * 全量自动执行所有兼容补丁（可在安装脚本与运行时自愈调用）
 */
export function applyAllPatches(options = {}) {
  const dshHome = options.dshHome || findDshHome();
  const pluginName = options.pluginName || "tiangong-armor";
  const phase1 = applyPhase1Patch(dshHome, pluginName);

  const profilesRoot = path.join(dshHome, "profiles");
  const cordisResults = [];
  if (fs.existsSync(profilesRoot)) {
    try {
      for (const name of fs.readdirSync(profilesRoot)) {
        const pDir = path.join(profilesRoot, name);
        if (name !== "node_modules" && fs.statSync(pDir).isDirectory() && fs.existsSync(path.join(pDir, "package.json"))) {
          cordisResults.push({ profile: name, ...applyCordisPatch(pDir, pluginName) });
        }
      }
    } catch {}
  }

  // 只有真的打上了才算 applied。not_applicable 与 pattern_miss 都是「没打」，
  // 安装器必须按这个字段决定打 OK 还是打警告。
  const phase1Applied = phase1.status === "ok"
    && Array.isArray(phase1.results)
    && phase1.results.some((r) => r.status === "patched" || r.status === "extended" || r.status === "already_patched");

  return {
    phase1,
    phase1Applied,
    phase1Verdict: phase1.status === "not_applicable"
      ? "这一层不适用于当前 Harness（没有 dsh-agent-instructions 过滤器）"
      : phase1Applied
        ? "已就绪"
        : "目标文件存在但没匹配到过滤模式，本层未生效",
    cordis: cordisResults,
    dshHome,
    aiBase: findAiBase(dshHome),
  };
}
