// Preset scope policy shared by runtime injection and configEditor writes.
// Only stable identifiers are saved; display names stay in the live DSH registry.
const MODES = new Set(["all", "exclude", "allowlist"]);

function ids(value, lower = false) {
  const items = Array.isArray(value) ? value : [];
  const names = items
    .filter((id) => typeof id === "string" && id.trim())
    .map((id) => id.trim());
  return [...new Set(lower ? names.map((id) => id.toLowerCase()) : names)];
}

export function scopeMode(config) {
  const mode = config?.presetMode;
  if (mode === undefined) {
    if (Object.prototype.hasOwnProperty.call(config || {}, "includePresets")) return "allowlist";
    return ids(config?.excludePresets).length ? "exclude" : "all";
  }
  return MODES.has(mode) ? mode : "invalid";
}

export function runtimeOnly(config) {
  return !["all", "exclude"].includes(scopeMode(config));
}

export function presetScope(config) {
  return {
    presetMode: scopeMode(config),
    includePresets: ids(config?.includePresets),
    excludePresets: ids(config?.excludePresets, true),
  };
}

export function scopeRevision(config) {
  const { presetMode, includePresets, excludePresets } = presetScope(config);
  return JSON.stringify([presetMode, includePresets.sort(), excludePresets.sort()]);
}

export function presetDecision(config, raw) {
  const mode = scopeMode(config);
  const id = String(raw || "").trim();
  if (mode === "allowlist" || mode === "invalid") {
    const allowed = mode === "allowlist" && id !== "" && ids(config?.includePresets).includes(id);
    return { preset: id, unknown: !id, excluded: !!id && !allowed };
  }
  const preset = id.toLowerCase();
  const ignored = mode === "exclude" ? ids(config?.excludePresets, true) : [];
  return {
    preset,
    unknown: !preset && ignored.length > 0,
    excluded: !!preset && ignored.includes(preset),
  };
}

function label(value) {
  if (typeof value === "string") return value.trim();
  if (value && typeof value === "object") return label(value["zh-CN"] || value.zh || value.en);
  return "";
}

export async function listPresets(ctx) {
  let registry = null;
  try {
    registry = typeof ctx?.get === "function" ? ctx.get("agentPresets") : ctx?.agentPresets;
  } catch {
    registry = null;
  }
  if (!registry) throw Error("DSH 的 Agent 预设服务尚未就绪，请稍后刷新。");
  const result = typeof registry.remoteExportList === "function"
    ? await registry.remoteExportList()
    : await registry.list?.();
  const rows = Array.isArray(result) ? result : result?.presets;
  if (!Array.isArray(rows)) throw Error("DSH 未返回有效的 Agent 预设列表。");
  const seen = new Set();
  return rows.map((row) => {
    const id = typeof row?.id === "string" ? row.id.trim() : "";
    if (!id || seen.has(id)) throw Error("DSH 返回的预设 ID 缺失或重复，请刷新后重试。");
    seen.add(id);
    return {
      id,
      name: label(row.name) || id,
      isDefault: row.isDefault === true || registry.defaultId === id,
      broken: row.broken ? label(row.broken?.message || row.broken) || "DSH 未能加载此预设" : "",
    };
  });
}

export function scopePatch(current, body, rows) {
  if (!MODES.has(body?.presetMode) || typeof body.base !== "string") {
    throw Error("预设模式无效，请刷新。");
  }
  if (scopeRevision(current) !== body.base) {
    throw Error("其他页面已修改预设范围，请刷新后重试。");
  }
  const mode = body.presetMode;
  if (mode === "all") return { presetMode: mode };
  const key = mode === "allowlist" ? "includePresets" : "excludePresets";
  const lower = mode === "exclude";
  const selected = ids(body[key], lower);
  if (!Array.isArray(body[key]) || selected.length !== body[key].length) {
    throw Error("选择中含有无效或重复的预设 ID，未保存。");
  }
  const saved = new Set(presetScope(current)[key]);
  const available = new Set(ids(rows.filter((row) => !row.broken).map((row) => row.id), lower));
  if (selected.some((id) => !saved.has(id) && !available.has(id))) {
    throw Error("所选预设已移除或加载失败，请刷新列表后重试。");
  }
  return { presetMode: mode, [key]: selected };
}
