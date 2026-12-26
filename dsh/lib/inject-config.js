// Read/write the granular injection config through DSH's official configEditor.
// Direct file writes are intentionally avoided: the editor validates, persists
// and coordinates the Loader so the live config matches what the panel sees.
import { createHash } from "node:crypto";
import { presetScope, scopePatch } from "./preset-scope.mjs";
import { excludedSessionIds } from "./preset-injection.js";

const EDITABLE_LAYER_FIELDS = ["main", "boost", "protocol", "armor"];
const PRESET_MODES = new Set(["all", "exclude", "allowlist"]);

function cleanList(value, { lower = false } = {}) {
  if (!Array.isArray(value)) return null;
  const out = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    let s = item.trim();
    if (!s) continue;
    if (lower) s = s.toLowerCase();
    if (!out.includes(s)) out.push(s);
  }
  return out;
}

function cleanLayers(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const out = {};
  for (const key of EDITABLE_LAYER_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(value, key)) out[key] = value[key] !== false;
  }
  return out;
}

/** Merge a UI patch into the current config, touching only allowlisted fields. */
export function mergeInjectConfig(current, patch) {
  const next = { ...(current && typeof current === "object" ? current : {}) };
  if (!patch || typeof patch !== "object") return next;
  if (Object.prototype.hasOwnProperty.call(patch, "enabled") && typeof patch.enabled === "boolean") {
    next.enabled = patch.enabled;
  }
  const presets = cleanList(patch.excludePresets, { lower: true });
  if (presets) next.excludePresets = presets;
  const included = cleanList(patch.includePresets);
  if (included) next.includePresets = included;
  if (Object.prototype.hasOwnProperty.call(patch, "presetMode")) {
    if (!PRESET_MODES.has(patch.presetMode)) throw Error("presetMode 只能是 all | exclude | allowlist");
    next.presetMode = patch.presetMode;
  }
  const sessions = cleanList(patch.excludeSessions);
  if (sessions) next.excludeSessions = sessions;
  for (const field of ["excludeProviders", "excludeModels"]) {
    const ids = cleanList(patch[field]);
    if (ids && patch[field].every((id) => typeof id === "string")) next[field] = ids;
  }
  const layers = cleanLayers(patch.layers);
  if (layers) next.layers = { ...(next.layers && typeof next.layers === "object" ? next.layers : {}), ...layers };
  return next;
}

export function describeInjectConfig(config, { preset } = {}) {
  const layers = config?.layers && typeof config.layers === "object" ? config.layers : null;
  const form = {
    enabled: config?.enabled !== false,
    ...presetScope(config),
    excludeSessions: excludedSessionIds(config),
    excludeProviders: cleanList(config?.excludeProviders) || [],
    excludeModels: cleanList(config?.excludeModels) || [],
    layers: layers ? {
      main: layers.main !== false,
      boost: layers.boost !== false,
      protocol: layers.protocol !== false,
      armor: layers.armor !== false,
    } : null,
    preset: typeof preset === "string" ? preset : "",
    layersActive: {
      main: config?.enabled !== false && (!layers || layers.main !== false),
      boost: config?.enabled !== false && (!layers || layers.boost !== false),
      protocol: config?.enabled !== false && (!layers || layers.protocol !== false),
      armor: config?.enabled !== false && (!layers || layers.armor !== false),
    },
  };
  const revision = createHash("sha256").update(JSON.stringify([
    form.enabled, form.layers, form.excludeSessions, form.excludeProviders, form.excludeModels,
    form.presetMode, form.includePresets, form.excludePresets,
  ])).digest("hex");
  return { ...form, revision };
}

export function findPluginEntry(ctx, packageName = "pujok-dsh", addressable) {
  let loader = null;
  try {
    loader = typeof ctx?.get === "function" ? ctx.get("loader") : ctx?.loader;
  } catch {
    loader = null;
  }
  const entries = typeof loader?.entries === "function" ? loader.entries() : addressable;
  if (!entries) return undefined;
  const names = new Set([packageName, "pujok-dsh", "dsh-purge-community", "dsh-purge"]);
  const candidates = [...entries].filter((entry) => names.has(entry?.options?.name) && !entry.disabled);
  const owner = ctx?.fiber?.entry;
  if (owner) return candidates.includes(owner) ? owner : undefined;
  return candidates.length === 1 ? candidates[0] : undefined;
}

export async function writeInjectConfig(ctx, patch, roster) {
  let editor = null;
  try {
    editor = typeof ctx?.get === "function" ? ctx.get("configEditor") : ctx?.configEditor;
  } catch {
    editor = null;
  }
  const edit = typeof editor?.edit === "function" ? editor.edit : editor?.editRow;
  if (typeof edit !== "function") return { ok: false, error: "host configEditor service unavailable" };
  const addressable = typeof editor.entries === "function" ? new Set(editor.entries()) : undefined;
  const entry = findPluginEntry(ctx, undefined, addressable);
  if (!entry) return { ok: false, error: "当前插件配置未能唯一定位，未保存" };
  if (addressable && !addressable.has(entry)) {
    return { ok: false, error: "loader entry is not addressable by configEditor" };
  }
  let result = null;
  await edit.call(editor, entry, (current) => {
    if (!roster && patch?.expectedRevision !== undefined
      && patch.expectedRevision !== describeInjectConfig(current).revision) {
      throw Object.assign(Error("配置已在其他入口更改，请重新读取后再保存。"), { code: "PUJOK_SETTINGS_CONFLICT" });
    }
    result = roster ? { ...current, ...scopePatch(current, patch, roster) } : mergeInjectConfig(current, patch);
    return result;
  });
  if (!result) return { ok: false, error: "configEditor did not apply the edit" };
  return { ok: true, config: describeInjectConfig(result) };
}
