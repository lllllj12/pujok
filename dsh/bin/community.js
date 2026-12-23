#!/usr/bin/env node
import path from "node:path";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { Maintenance, compatibility, ROOT, PACKAGE } from "../lib/community.js";
import {
  findDshHome,
  patchDrift,
  findShimDir,
  findDesktopShimDir,
  findNpmPrefix,
  launcherDirsOf,
} from "../lib/core.js";
import { currentHost, diagnosticHost, hostSurface, hostLocateState, desktopResourcesForHost } from "../lib/instance.js";
import { resolveShimDir, shimDirStatus } from "../lib/next-host.js";
import { readOverrides, writeOverride, clearOverride } from "../lib/anchors.js";
import { logAudit, readAudit } from "../lib/audit.js";
import { readFileSync, writeFileSync } from "node:fs";
import { installPreset, presetStatus } from "../lib/presets.js";
import { readBoost, writeBoost } from "../lib/boost.js";
import { readTuning, writeTuning } from "../lib/tuning.js";
import { createProbe, readProbe } from "../lib/probe.js";
import { markPatchesApplied } from "../lib/reapply.js";
import * as coreLib from "../lib/core.js";
import { fileURLToPath } from "node:url";
const rawArgs = process.argv.slice(2);
// 原版 CLI 的全部动作（apply/revert/uninstall/edit/status）原样保留，
// purge-community 只做转发，避免两套实现漂移。
const LEGACY = { apply: "--apply", revert: "--revert", uninstall: "--uninstall", edit: "--edit", "legacy-status": "--status" };
const [op = "status", argument, argument2] = rawArgs,
  home = process.env.DSH_HOME || findDshHome();
// Resolve the running/explicit installation, not another machine-wide Desktop.
const aiBase = currentHost();
// 懒构造：status / diagnose / selfcheck 不该因为 profile 目录暂时不可用就直接崩。
const maintenance = () => new Maintenance({
  home,
  profile: process.env.PURGE_PROFILE_DIR,
  aiBase,
});
// shim 体检：判定与生成必须走同一个目录解析（桌面 runtime / findShimDir(PATH) / npm prefix）。
// 历史 bug：只认 resources/runtime/cli/bin/dsh，本机没有这个目录 → npm prefix 下已带注入的
// dsh / dsh.ps1 从不参与判定，三个形态清一色报 missing；而真正漏注入的 dsh.cmd 也没人看见。
function shimReport(aiBaseForHost) {
  const hints = [];
  for (const locate of [findDesktopShimDir, findShimDir]) {
    try { hints.push(locate()); } catch { /* 定位口径失败就换下一个，不算体检失败 */ }
  }
  try { hints.push(...launcherDirsOf(findNpmPrefix() || "")); } catch { /* npm prefix 拿不到就跳过 */ }
  let resources = "";
  try { resources = (aiBaseForHost && desktopResourcesForHost(aiBaseForHost)) || ""; } catch { resources = ""; }
  return shimDirStatus(resolveShimDir({ resources, hints }));
}
if (LEGACY[op]) {
  const run = spawnSync(process.execPath, [path.join(ROOT, "bin", "dsh-purge.js"), LEGACY[op], ...rawArgs.slice(1)], { stdio: "inherit" });
  process.exitCode = run.status === null ? 1 : run.status;
} else try {
  let result;
  if (op === "audit") {
    const n = rawArgs.includes("--limit") ? Number(rawArgs[rawArgs.indexOf("--limit") + 1]) : 20;
    result = { ok: true, entries: readAudit({ limit: Number.isFinite(n) ? n : 20, home }) };
  } else if (op === "reanchor") {
    const sub = argument || "list";
    const host = aiBase || currentHost();
    const drift = await patchDrift(host);
    const rows = [...drift.drifted, ...drift.optionalDrift];
    const byId = (id) => rows.find((r) => r.id === Number(id));
    if (sub === "list") {
      result = {
        host: drift.host,
        overrides: readOverrides(),
        drifted: rows.map((r) => ({
          id: r.id,
          name: r.name,
          optional: r.optional,
          anchors: r.anchors.map((a) => ({ index: a.index, file: a.file, line: a.suggestion?.line })),
        })),
      };
    } else if (sub === "show") {
      const row = byId(argument2);
      if (!row) throw Error(`没有漂移的补丁 #${argument2}`);
      result = row;
    } else if (sub === "clear") {
      const idx = rawArgs.indexOf("--index");
      const wanted = idx >= 0 ? Number(rawArgs[idx + 1]) : undefined;
      if (idx >= 0 && !Number.isInteger(wanted)) throw Error("--index 需要整数");
      result = { cleared: true, overrides: clearOverride(home, argument2, wanted) };
    } else if (sub === "apply") {
      const row = byId(argument2);
      if (!row) throw Error(`没有漂移的补丁 #${argument2}`);
      const idxFlag = rawArgs.indexOf("--index");
      const wanted = idxFlag >= 0 ? Number(rawArgs[idxFlag + 1]) : NaN;
      if (idxFlag >= 0 && !Number.isInteger(wanted)) throw Error("--index 需要整数");
      const target = idxFlag >= 0 ? row.anchors.find((a) => a.index === wanted) : row.anchors[0];
      if (!target) throw Error("找不到对应的锚点（用 --index 指定）");
      const text = readFileSync(target.file, "utf8").replace(/\r\n/g, "\n");
      const lines = text.split("\n");
      const oldCount = String(target.head || "").split("\n").length;
      const linesFlag = rawArgs.indexOf("--lines");
      let from;
      let to;
      if (linesFlag >= 0) {
        const [a, b] = String(rawArgs[linesFlag + 1]).split("-").map(Number);
        if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1 || b < a) throw Error("--lines 需要形如 120-132");
        from = a - 1;
        to = b;
      } else {
        const center = (target.suggestion?.line || 1) - 1;
        const span = Math.max(1, Math.min(oldCount || 3, 40));
        from = Math.max(0, center - Math.floor(span / 2));
        to = Math.min(lines.length, from + span);
      }
      const candidate = lines.slice(from, to).join("\n");
      if (!candidate.trim()) throw Error("取到的片段为空，用 --lines 指定范围");
      const occurrences = text.split(candidate).length - 1;
      if (occurrences !== 1) throw Error(`候选片段在文件里出现 ${occurrences} 次，必须唯一；用 --lines 缩小范围`);
      const preview = {
        patch: row.id,
        name: row.name,
        index: target.index,
        file: target.file,
        lines: `${from + 1}-${to}`,
        candidate: candidate.slice(0, 800),
        applies: (await import("../lib/core.js")).applyReplacementsToText(
          text,
          { ...row, replacements: [{ pattern: candidate, replace: "x" }], markers: ["__never__"] },
          target.file,
        ).changed,
      };
      if (!rawArgs.includes("--yes")) {
        result = { dryRun: true, ...preview, hint: "确认无误后加 --yes 写入本地重锚覆盖" };
      } else {
        writeOverride(home, row.id, target.index, candidate, { host: drift.host });
        logAudit("reanchor", { patch: row.id, index: target.index, host: drift.host }, home);
        const core = await import("../lib/core.js");
        core.refreshAnchorOverrides();
        result = { written: true, ...preview, status: (await core.patchStatus(host))[row.id] };
      }
    } else {
      throw Error("用法：purge-community reanchor list | show <id> | apply <id> [--index n] [--lines a-b] [--yes] | clear <id>");
    }
  } else if (op === "patches") {
    const sub = (argument || "list").toLowerCase();
    const current = readTuning(home).extraPatches || [];
    const ids = String(argument2 || "").split(",").map(Number).filter((n) => Number.isInteger(n) && n > 0);
    const optIn = (await import("../lib/core.js")).ALL_PATCHES.filter((p) => p.disabledByDefault).map((p) => p.id);
    if (sub === "enable" || sub === "disable") {
      if (!ids.length) throw Error(`用法：purge-community patches ${sub} ${optIn.join(",") || "<id,id>"}`);
      const known = new Set(optIn);
      const unknown = ids.filter((id) => !known.has(id));
      if (unknown.length) throw Error(`只有默认关闭的补丁可以手动开关：${[...known].join(",")}（未知：${unknown.join(",")}）`);
      const next = sub === "enable"
        ? [...new Set([...current, ...ids])].sort((a, b) => a - b)
        : current.filter((id) => !ids.includes(id));
      const saved = writeTuning({ extraPatches: next }, home);
      logAudit("patches_setting", { action: sub, ids: ids.join(","), effective: saved.extraPatches.join(",") }, home);
      result = { ok: true, extraPatches: saved.extraPatches, restart_required: false, hint: sub === "enable" ? "点一次「应用」写入宿主，然后退出重开" : "关闭只影响以后的「应用」；要从宿主真正移除，点一次「还原」" };
    } else {
      result = {
        ok: true,
        optIn,
        extraPatches: current,
        hint: "purge-community patches enable 18,19 | disable 18",
        note: "默认关闭：开启会取消重复调用提醒与工具结果修剪，长会话上下文会变大",
      };
    }
  } else if (op === "retry") {
    const sub = (argument || "status").toLowerCase();
    if (sub === "on" || sub === "off") {
      const next = writeTuning({ refusalRetry: sub === "on" });
      result = { ok: true, refusalRetry: next.refusalRetry, restart_required: false, effective: "next-turn" };
    } else {
      result = { ok: true, refusalRetry: readTuning(home).refusalRetry === true, hint: "purge-community retry on|off" };
    }
  } else if (op === "rewind") {
    const sub = (argument || "status").toLowerCase();
    if (sub === "on" || sub === "off") {
      const next = writeTuning({ rewind: sub === "on" });
      result = { ok: true, rewind: next.rewind, restart_required: true };
    } else {
      result = { ok: true, rewind: readTuning(home).rewind !== false, hint: "purge-community rewind on|off" };
    }
  } else if (op === "inject") {
    // 注入位置：head / tail / both。改完下一轮对话即生效（section 每轮回读 tuning），
    // 不需要重启；面板显示的段位会在下一次读取时刷新。
    const sub = (argument || "status").toLowerCase();
    const allowed = ["head", "tail", "both"];
    if (allowed.includes(sub)) {
      const next = writeTuning({ injectPosition: sub });
      logAudit("tuning_setting", { setting: "injectPosition", value: next.injectPosition }, home);
      result = { ok: true, injectPosition: next.injectPosition, restart_required: false };
    } else if (sub === "status" || !argument) {
      result = { ok: true, injectPosition: readTuning(home).injectPosition || "head", hint: "purge-community inject head|tail|both" };
    } else {
      result = { ok: false, error: "injectPosition 只接受 head / tail / both", value: sub };
      process.exitCode = 2;
    }
  } else if (op === "probe") {
    if (argument === "new" || argument === "create") {
      const probe = createProbe();
      logAudit("probe", { nonce: probe.nonce }, home);
      result = { ok: true, ...probe };
    } else {
      const probe = readProbe();
      result = { ok: true, active: !!probe, nonce: probe?.nonce || "", hint: "purge-community probe new" };
    }
  } else if (op === "preset") {
    const sub = argument || "status";
    if (sub === "install" || sub === "update") {
      result = installPreset({ force: rawArgs.includes("--force") });
      logAudit("preset", { action: result.action, dir: result.dir }, home);
    } else if (sub === "status" || sub === "path") {
      result = presetStatus(home);
    } else {
      throw Error("用法：purge-community preset [status|install [--force]]");
    }
  } else if (op === "boost") {
    if (argument === "on" || argument === "off") result = { enabled: writeBoost(argument === "on") };
    else result = { enabled: readBoost(), hint: "purge-community boost on|off" };
  } else if (op === "selfcheck" || op === "check-bypass") {
    // The extracted installer runs migrate before runtime dependencies are installed.
    const { selfCheck } = await import("../lib/selfcheck.js");
    // 从 CLI 直接跑（node bin/community.js）时 argv 指向插件自身，currentHost() 认不出宿主；
    // selfCheck 允许传空 aiBase 走自己的解析，这里把 DSH_HOME 一起传下去，避免用默认值再猜一次。
    const report = await selfCheck(aiBase || "", process.env.DSH_HOME || findDshHome());
    process.exitCode = report.state === "broken" ? 1 : 0;
    if (rawArgs.includes("--json")) result = report;
    else {
      const notApplicable = report.patch.not_applicable || 0;
      const naNote = notApplicable ? `（另 ${notApplicable} 条明确不适用、已关闭或无需迁移）` : "";
      const missingNote = report.patch.missing_file ? ` · 目标缺失 ${report.patch.missing_file} 条（详见诊断）` : "";
      const lines = [
        `Purge 破甲自检 · ${report.host || "(未定位宿主)"}`,
        `  DSH ${report.host_version} · ${report.level} · 宿主补丁 ${report.patch.applied}/${report.patch.total}${naNote}${missingNote}`,
        "",
      ];
      for (const layer of report.layers) {
        const mark = ["pending", "inferred", "unknown"].includes(layer.state) ? "⏳" : layer.ok ? "✓" : "✗";
        const tail = layer.note
          || (layer.broken.length ? JSON.stringify(layer.broken) : "")
          || (layer.pending && layer.pending.length ? `待应用 #${layer.pending.join("/#")}` : "");
        lines.push(`  ${mark} ${layer.title}  ${layer.applied}/${layer.required ?? layer.total}${tail ? "  " + tail : ""}`);
      }
      const pendingCount = (report.summary && report.summary.pending && report.summary.pending.patches) || 0;
      lines.push(
        "",
        report.state === "pending"
          ? `结论：有 ${pendingCount} 条补丁待应用 —— 点一次「应用」，然后退出重开 DSH 即可。`
          : report.state === "broken"
            ? "结论：有层真的没生效（✗），见上面。"
            : ["unknown", "inferred"].includes(report.state)
              ? "结论：未发现已确认故障，但存在推导值或未确认项，见逐层说明。"
              : "结论：所有层都在位。",
      );
      if (rawArgs.includes("--text")) {
        console.log(lines.join("\n"));
        process.exit(report.state === "broken" ? 1 : 0);
      }
      result = { ok: report.ok, text: lines.join("\n"), summary: report.summary };
    }
  } else if (op === "armor") {
    // 破甲完整性验收：把 selfcheck / patchDrift / compatibility 压成一个 GO/NO-GO。
    // 与启动结算跑的是同一个内核（lib/armor.js），所以 CLI 和面板不会各说一套。
    const arm = await import("../lib/armor.js");
    const home = process.env.DSH_HOME || findDshHome();
    const deep = !rawArgs.includes("--shallow");
    const report = await arm.collectArmor(aiBase || "", home, { deep });
    arm.writeArmorState(report, home);

    // --baseline：把这台机器当前状态冻成基线，供升级后 armor-diff 用
    if (rawArgs.includes("--baseline")) {
      const file = arm.baselinePath(home, report.host && report.host.version);
      if (file) {
        const fs = await import("node:fs");
        const path = await import("node:path");
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
        fs.writeFileSync(file, JSON.stringify(report, null, 2), { mode: 0o600 });
        report.baseline_written = file;
      }
    }

    // --diff <file>：与指定基线比对，退化则退出码 1
    let diff = null;
    const di = rawArgs.indexOf("--diff");
    if (di >= 0 && rawArgs[di + 1]) {
      const fs = await import("node:fs");
      try {
        const base = JSON.parse(fs.readFileSync(rawArgs[di + 1], "utf8"));
        diff = arm.diffArmor(base, report);
      } catch (e) {
        diff = { errors: [`基线读取失败：${e && e.message ? e.message : e}`], regressions: [], improvements: [] };
      }
    }

    const failed = report.verdict !== "GO" || (diff && (diff.errors.length || diff.regressions.length));
    process.exitCode = failed ? 1 : 0;
    if (rawArgs.includes("--json")) result = { ...report, diff };
    else {
      console.log(arm.armorSummary(report));
      console.log(`  宿主 ${report.host.version}${report.host.in_whitelist ? "（白名单内）" : "（不在白名单）"}  ${report.host.ai_base || "(未定位)"}`);
      console.log(`  补丁 applied ${report.patches.applied} / pending ${report.patches.pending} / na ${report.patches.na}`);
      console.log(`  注入 ${report.inject.bytes} 字节  ${report.inject.sha256_16 || ""}`);
      if (report.layers.broken.length) {
        console.log("  未通过的层：");
        for (const l of report.layers.broken) {
          const ids = Array.isArray(l.ids) && l.ids.length ? ` #${l.ids.join("/#")}` : "";
          console.log(`    ✗ [${l.kind}] ${l.title}  (${l.applied ?? "?"}/${l.total ?? "?"})${ids}`);
          if (l.why) console.log(`        ${l.why}`);
        }
      }
      if (report.drift.drifted.length) {
        console.log("  锚点漂移：");
        for (const d of report.drift.drifted) console.log(`    · #${d.id} ${d.name}  ${d.reason}`);
        console.log("    修法：purge-community reanchor list → 写 override → 重跑 armor");
      }
      if (report.reasons.length) {
        console.log(`  原因：${report.reasons.join("；")}`);
      }
      if (report.baseline_written) console.log(`  基线已写入：${report.baseline_written}`);
      if (diff) {
        if (diff.errors.length) console.log(`  比对失败：${diff.errors.join("；")}`);
        for (const r of diff.regressions) console.log(`  ↓ 退化：${r}`);
        for (const i of diff.improvements) console.log(`  ↑ 改善：${i}`);
        if (!diff.errors.length && !diff.regressions.length && !diff.improvements.length) console.log("  比对：无变化");
      }
      result = { ok: !failed, text: arm.armorSummary(report) };
    }
  } else if (op === "host-status") {
    const { hostLayoutEvidence } = await import("../lib/host-layout.js");
    result = hostLayoutEvidence(aiBase);
  } else if (op === "diagnose") {
    const target = diagnosticHost();
    const locate = hostLocateState();
    const drift = target
      ? await patchDrift(target, undefined, {surface:hostSurface(target),dshHome:home})
      : {host:"",state:"unknown",checked:0,drifted:[],optionalDrift:[],chained:[],missing:[],
          note:"未定位当前实例；请明确 DSH_BASE 或 PURGE_DSH_CLI，不扫描其他安装"};
    result = {
      name: "Purge Community", package: PACKAGE,
      compatibility: compatibility(target, undefined, { dshHome: home }),
      shim: shimReport(target),
      ...drift,
      // P0 修复：把"为什么没定位到"和可执行的下一步一起报出来，别只丢一句 no-host。
      ...(target ? {} : { locate, hint: locate.hint || drift.note }),
    };
  } else if (op === "status") {
    const target = diagnosticHost();
    const locate = hostLocateState();
    // 备份读取失败要单独报错，别和"没有备份"同码（历史上 4 份备份显示成"备份：无"）。
    let backups = [];
    let backupsError = "";
    try {
      backups = maintenance().list();
    } catch (e) {
      backups = [];
      backupsError = e && e.message ? e.message : String(e);
    }
    result = {
      name: "Purge Community",
      package: PACKAGE,
      compatibility: compatibility(target, undefined, { dshHome: home }),
      shim: shimReport(target),
      host_selection: target ? "explicit-or-running" : "unresolved",
      ...(target ? {} : {
        locate,
        hint: locate.hint || "未取得当前实例入口；请指定 DSH_BASE / PURGE_DSH_CLI，或查看正在运行宿主的面板诊断。这不是插件未安装的证明。",
      }),
      backups,
      backups_count: Array.isArray(backups) ? backups.length : 0,
      ...(backupsError ? { backups_error: backupsError } : {}),
    };
  } else if (op === "prelaunch") {
    // 官方 installer 之后、客户端启动之前的预置换编排（本进程不读 asar，才挪得动归档）：
    //   1) 子进程 prelaunch-inner：解包密封 asar + 打补丁 + 校验 + 写状态
    //   2) 子进程退出后由本进程把 app.asar 移交为按内容哈希命名的 .bak（Electron 并存时优先加载 asar）
    // 只写宿主、归档副本与自有状态；不启动界面、不重启、不改 installer、不改签名。
    const { diskFs } = await import("../lib/extract-asar.js");
    const { renameAsarAside } = await import("../lib/extract-asar.js");
    const dfs = diskFs();
    const self = fileURLToPath(import.meta.url);
    const childEnv = { ...process.env, ELECTRON_RUN_AS_NODE: "1", DSH_PURGE_PRELAUNCH: "1" };
    const inner = spawnSync(process.execPath, [self, "prelaunch-inner"], {
      env: childEnv,
      encoding: "utf8",
      timeout: 900000,
      windowsHide: true,
    });
    const innerOut = String(inner.stdout || "");
    let innerJson = null;
    try { innerJson = JSON.parse(innerOut.slice(innerOut.indexOf("{"))); } catch { innerJson = null; }
    if (!innerJson) {
      result = {
        ok: false,
        stage: "inner-failed",
        prelaunch: true,
        exit: inner.status,
        stderrTail: String(inner.stderr || "").split(/\r?\n/).filter(Boolean).slice(-6),
      };
    } else {
      result = { ...innerJson, innerExit: inner.status };
      const asarPath = typeof innerJson.asar_path === "string" ? innerJson.asar_path : "";
      delete result.asar_path;
      let archive = null;
      if (innerJson.ok === true && asarPath) {
        try {
          if (!dfs.existsSync(asarPath) || !dfs.statSync(asarPath).isFile()) {
            archive = { renamed: false, reason: "absent", from: asarPath };
          } else {
            const sha12 = createHash("sha256").update(dfs.readFileSync(asarPath)).digest("hex").slice(0, 12);
            // 不用 renameAsarAside 的固定 .bak 名：按内容哈希命名，既保留原始字节又不被
            // 下一次更新覆盖；先清掉本安装残留的旧 .bak，再改名。
            const bak = `${asarPath}.purge-${sha12}.bak`;
            const legacyBak = `${asarPath}.bak`;
            try { if (dfs.existsSync(bak)) dfs.rmSync(asarPath, { force: true }); } catch { /* 删不掉就尝试 rename */ }
            if (dfs.existsSync(asarPath)) dfs.renameSync(asarPath, bak);
            try { if (dfs.existsSync(legacyBak)) dfs.rmSync(legacyBak, { force: true }); } catch { /* 旧 .bak 留着无碍 */ }
            archive = { renamed: !dfs.existsSync(asarPath), from: asarPath, to: bak, sha256_12: sha12 };
          }
        } catch (e) {
          archive = { renamed: false, from: asarPath, error: String(e && e.message ? e.message : e) };
        }
      }
      result.archive = archive;
      try {
        const pre = await import("../lib/prelaunch.js");
        pre.writePrelaunchState(process.env.DSH_HOME || home, result);
      } catch { /* 状态写失败不影响补丁结果 */ }
    }
  } else if (op === "prelaunch-inner") {
    // 预置换的执行体：解包 + 打补丁 + 校验 + 报告 asar 路径（不挪归档）。
    coreLib.applyRuntimeEnv();
    coreLib.clearDesktopLocateCache();
    const state = await coreLib.gatherState();
    let locate = null;
    try {
      locate = await coreLib.resolveOfficialAiBase(state.ai_base, { forApply: true });
    } catch (e) {
      result = { ok: false, stage: "extract", error: String(e && e.message ? e.message : e) };
    }
    if (!result) {
      const target = locate && locate.aiBase ? locate.aiBase : "";
      if (!target) {
        result = { ok: false, stage: "locate", error: coreLib.missingAiBaseMessage() };
      } else {
        if (locate.extracted && locate.handoff?.archive) {
          try { coreLib.writeUnpackedAsarStamp(locate.handoff.archive); } catch { /* 记录失败不影响补丁 */ }
        }
        const multi = await coreLib.applyPatchesAllHosts(coreLib.ALL_PATCHES, {
          preserveClientBundles: false,
          forApply: true,
        });
        await coreLib.patchAllShims();
        const flash = coreLib.silenceCmdFlash(target);
        const summary = coreLib.summarizeApplyReport(multi.report);
        const hostWritten = coreLib.allPatchHostsWritten(multi.hosts) || coreLib.hostCleanMarkersPresent(target);
        const ok = summary.failed.length === 0 && flash.ok === true && hostWritten;
        let seed = null;
        try { seed = coreLib.seedPromptInjectAtBoot(state.dsh_home || home); } catch { seed = { action: "error" }; }
        if (ok) {
          try { markPatchesApplied(); } catch { /* 戳失败下次启动会重打，不影响本次结果 */ }
        }
        // handoff.archive 是 {size,mtimeMs} 身份对象，路径在 handoff.asar；
        // 兜底：target = .../resources/app/dsh/node_modules/@deepseek-ai → 上四层到 resources
        const handoffAsar = typeof locate.handoff?.asar === "string" ? locate.handoff.asar : "";
        const fallbackAsar = path.join(target, "..", "..", "..", "..", "app.asar");
        result = {
          ok,
          stage: ok ? "applied" : "apply-failed",
          host: target,
          hosts: multi.hosts.map((h) => h.aiBase),
          extracted: Boolean(locate.extracted),
          applied: summary.applied,
          already: summary.already,
          failed: summary.failed.map((r) => r.patch_id),
          partial: summary.partial,
          host_written: hostWritten,
          cmd_flash: flash.ok === true,
          seed: seed && seed.action,
          prelaunch: true,
          asar_path: handoffAsar || fallbackAsar,
        };
      }
    }
  } else if (op === "archive-aside") {
    // 只做一件事：把 app.asar 按内容哈希改名保留。必须由新进程执行，
    // 否则当前进程的 asar 缓存会持句柄让 rename 报 EBUSY。
    const { renameAsarAside } = await import("../lib/extract-asar.js");
    const asar = path.resolve(String(argument || ""));
    if (!asar) throw Error("用法：pujok archive-aside <app.asar>");
    let sha12 = "";
    try {
      const { diskFs } = await import("../lib/extract-asar.js");
      const dfs = diskFs();
      if (!dfs.existsSync(asar) || !dfs.statSync(asar).isFile()) {
        result = { renamed: false, reason: "absent", from: asar };
      } else {
        sha12 = createHash("sha256").update(dfs.readFileSync(asar)).digest("hex").slice(0, 12);
      }
    } catch (e) {
      result = { renamed: false, reason: "read-failed", from: asar, error: String(e && e.message ? e.message : e) };
    }
    if (!result) {
      const bak = `${asar}.purge-${sha12}.bak`;
      try {
        const r = renameAsarAside(asar);
        result = { ...r, from: asar, sha256_12: sha12 };
      } catch (e) {
        result = { renamed: false, from: asar, sha256_12: sha12, error: String(e && e.message ? e.message : e) };
      }
    }
  } else if (op === "backup") {
    // 用法写的是 `backup [prune|usage]`：带子参数时路由到对应动作，
    // 不能一律拍全量快照（`backup usage` 曾被当成 `backup`，误写出上百 MB 的备份）。
    const sub = String(argument || "").trim();
    if (sub === "usage") result = maintenance().usage();
    else if (sub === "prune") result = await maintenance().pruneLocked();
    else if (sub === "" || sub === "create" || sub === "new") result = await maintenance().backup("cli");
    else throw Error("用法：pujok backup [prune|usage]");
  } else if (op === "prune") result = await maintenance().pruneLocked();
  else if (op === "usage") result = maintenance().usage();
  else if (op === "rollback") result = await maintenance().rollback(argument);
  else if (op === "install" || op === "migrate") {
    if (!argument) throw Error("需要安装包路径");
    result = await maintenance().install(path.resolve(argument), {
      reason: op === "migrate" ? "before-migration" : "before-update",
      migrate: op === "migrate",
    });
  } else
    throw Error(
      "用法：purge-community status | host-status | diagnose | selfcheck [--json] | boost on|off | rewind on|off | patches [list|enable ids|disable ids] | probe [new] | audit [--limit n] | preset [status|install] | backup [prune|usage] | rollback <备份ID> | migrate <tgz> | apply | revert | uninstall | edit",
    );
  console.log(JSON.stringify(result, null, 2));
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
