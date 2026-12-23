/**
 * DSH NEXT 宿主家族（第三方桌面壳 `dsh-desktop-next`）。
 *
 * 设计约束（对应 review 意见）：
 *  1. 只认包证据：根 `package.json` 的 `name` + `main` 必须存在，绝不看 exe 文件名；
 *  2. 与官方 `@deepseek-ai/dsh-desktop-host` 家族完全分开，不进入
 *     `QUALIFIED_HOST_VERSIONS` 的资格判定，也不改变官方路径的失败语义；
 *  3. 布局差异集中在这里说明：NEXT 的 `@deepseek-ai` 位于应用根 `node_modules/`，
 *     没有官方那种 `dsh/node_modules/` 前缀。
 */
import fs from "node:fs";
import path from "node:path";

export const NEXT_FAMILY = Object.freeze({
  id: "dsh-desktop-next",
  product: "DSH NEXT",
  // 独立家族：补丁锚点未经逐条回归，不参与官方 qualified 判定
  qualified: false,
});

/** 该 package.json 是否属于 NEXT 家族（第三方桌面壳）。 */
export function isNextPackage(meta) {
  return Boolean(meta) && meta.name === NEXT_FAMILY.id;
}

/** 把根 package.json 转成身份对象；与官方 identity 的返回形状保持一致。 */
export function nextIdentity(meta) {
  if (!isNextPackage(meta)) return null;
  return {
    kind: "next",
    family: NEXT_FAMILY.id,
    product: NEXT_FAMILY.product,
    package: meta.name,
    version: typeof meta.version === "string" ? meta.version : "",
  };
}

/** NEXT 的 @deepseek-ai 只可能在这两个位置（解包目录优先于归档旁路）。 */
export function nextAiBaseCandidates(resources) {
  if (!resources) return [];
  return [
    path.join(resources, "app", "node_modules", "@deepseek-ai"),
    path.join(resources, "app.asar.unpacked", "node_modules", "@deepseek-ai"),
  ];
}

/** NEXT 的官方 CLI 修复位置（只看 resources 结构；"本机 shim 是否在位"走 resolveShimDir）。 */
export function nextCliShim(resources) {
  const dir = nextCliShimDir(resources);
  return dir ? path.join(dir, "dsh") : "";
}

/** 官方 CLI 修复目录（resources/runtime/cli/bin）；不存在返回空串。 */
export function nextCliShimDir(resources) {
  return resources ? path.join(resources, "runtime", "cli", "bin") : "";
}

/**
 * shim 的三种合法形态。判定和生成必须认同一组名字，
 * 少一个形态就会出现"生成了却没算作在位"的半盲区（历史 bug：只认无扩展名的 dsh）。
 */
export const SHIM_LAUNCHER_NAMES = Object.freeze(["dsh.cmd", "dsh.ps1", "dsh"]);

/** 注入标记就是现有 shim 里那一行；与 core 的 patchShim 生成文本保持一致。 */
// P3：写入侧已换成 pujok 标记；检测侧同时认旧标记（老 shim 还在磁盘上）。
export const SHIM_INJECT_MARKERS = ["pujok shim begin", "dsh-purge shim begin"];
export const SHIM_INJECT_MARKER = SHIM_INJECT_MARKERS[0];

function isFile(fp) {
  try {
    return fs.statSync(fp).isFile();
  } catch {
    return false;
  }
}

function dirHasLauncher(dir) {
  return !!dir && SHIM_LAUNCHER_NAMES.some((name) => isFile(path.join(dir, name)));
}

/**
 * 统一的 shim 目录解析：不再只看 `resources/runtime/cli/bin`（本机根本没有这个目录，
 * 于是 npm prefix 下的真 shim 从来不参与判定，三个形态清一色报 missing）。
 *
 * 顺序：桌面官方 runtime → 调用方给的 hints（由 core 现有函数算出：
 * findDesktopShimDir() / findShimDir()(内含 PATH 与 npm prefix) / launcherDirsOf(findNpmPrefix())）。
 * 这里只做"取第一个真的含 launcher 的目录"，不新写扫描。
 */
export function resolveShimDir({ resources = "", hints = [] } = {}) {
  const seen = new Set();
  const candidates = [];
  const push = (dir) => {
    const norm = dir ? path.normalize(String(dir)) : "";
    if (!norm || seen.has(norm.toLowerCase())) return;
    seen.add(norm.toLowerCase());
    candidates.push(norm);
  };
  push(nextCliShimDir(resources));
  for (const hint of Array.isArray(hints) ? hints : [hints]) push(hint);
  return candidates.find(dirHasLauncher) || "";
}

const SHIM_HEAD_BYTES = 8192;

/**
 * 单个 launcher 的状态：
 *  - missing           文件不在
 *  - binary            不是文本 shim（真 exe/二进制），不算我们的注入目标
 *  - injected          带 `dsh-purge shim begin` 且带 DSH_HOME（与 core 的判定同口径）
 *  - present-no-inject 文件在、但缺注入标记 —— 必须单独报，不能和 missing 混成一个
 */
export function shimLauncherState(fp) {
  if (!isFile(fp)) return "missing";
  let head = "";
  try {
    const fd = fs.openSync(fp, "r");
    try {
      const buf = Buffer.allocUnsafe(SHIM_HEAD_BYTES);
      const n = fs.readSync(fd, buf, 0, SHIM_HEAD_BYTES, 0);
      if (buf.subarray(0, n).includes(0)) return "binary";
      head = buf.subarray(0, n).toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return "missing";
  }
  const injected = SHIM_INJECT_MARKERS.some((m) => head.includes(m)) && head.includes("DSH_HOME");
  return injected ? "injected" : "present-no-inject";
}

/** 一个 shim 目录的三形态体检结果（供 CLI 直接打印/序列化）。 */
export function shimDirStatus(dir) {
  const out = {
    dir: dir || "",
    marker: SHIM_INJECT_MARKER,
    launchers: [...SHIM_LAUNCHER_NAMES],
    cmd: "missing",
    ps1: "missing",
    bin: "missing",
  };
  /* Windows 上 core.patchShim 有意不注入 dsh.cmd（会闪控制台、npm 会重写它），反而剥掉旧钉入；
     期望集合只算 dsh.ps1 + dsh，否则状态页永远显示 half-injected。
     非 Windows 仍按三种形态全算，保持旧行为。 */
  const expected = process.platform === "win32"
    ? SHIM_LAUNCHER_NAMES.filter((name) => name !== "dsh.cmd")
    : [...SHIM_LAUNCHER_NAMES];
  if (!dir) return { ...out, injected: 0, present_no_inject: 0, missing: expected.length, expected: expected.length, summary: "no-shim-dir" };
  out.cmd = shimLauncherState(path.join(dir, "dsh.cmd"));
  out.ps1 = shimLauncherState(path.join(dir, "dsh.ps1"));
  out.bin = shimLauncherState(path.join(dir, "dsh"));
  const stateOf = { "dsh.cmd": out.cmd, "dsh.ps1": out.ps1, dsh: out.bin };
  const states = expected.map((name) => stateOf[name]);
  out.expected = expected.length;
  out.injected = states.filter((s) => s === "injected").length;
  out.present_no_inject = states.filter((s) => s === "present-no-inject").length;
  out.missing = states.filter((s) => s === "missing").length;
  out.summary = out.present_no_inject
    ? "half-injected"
    : out.missing === expected.length
      ? "missing"
      : out.injected === expected.length
        ? "injected"
        : "partial";
  return out;
}

/**
 * CLI 修复结论。NEXT 没有官方那套 `runtime/cli/bin/dsh` shim：
 *  - 没有 shim → 明确 notApplicable，`ok` 保持 false（我们确实没修、也没验证）；
 *  - 居然有 shim → 说明这是未知变体，按失败处理，交由调用方拦下换包。
 * 绝不返回 `ok: true` 来表达“跳过”。
 */
export function nextCliRepairVerdict({ shimExists = false } = {}) {
  if (shimExists) {
    return {
      ok: false,
      notApplicable: false,
      status: "unsupported_family",
      reason: "next_family_cli_shim_present_but_unsupported",
    };
  }
  return {
    ok: false,
    notApplicable: true,
    status: "not_applicable",
    reason: "next_family_has_no_runtime_cli",
  };
}
