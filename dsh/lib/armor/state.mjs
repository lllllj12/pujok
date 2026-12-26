// Persistent diagnostics counters for the armor engine.
// Stored under $DSH_HOME/pujok-dsh/armor-engine-state.json (plugin-owned state file).
import fs from "node:fs";
import path from "node:path";
import { atomicWriteSync } from "../atomic-files.js";

export const ARMOR_ENGINE_STATE_FILE = "armor-engine-state.json";

export function armorEngineStatePath(home) {
  return home ? path.join(home, "pujok-dsh", ARMOR_ENGINE_STATE_FILE) : "";
}

export function emptyArmorEngineState() {
  return {
    streams: 0,
    shaped: 0,
    retries: 0,
    recovered: 0,
    exhausted: 0,
    emptyAfterRetry: 0,
    banners: 0,
    retryErrors: 0,
    rescueToolCalls: 0,
    lastAt: "",
    lastFrame: "",
    lastModel: "",
    lastRefused: "",
    lastError: "",
  };
}

function normalizeState(input) {
  const out = emptyArmorEngineState();
  const src = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  for (const key of Object.keys(out)) {
    if (typeof out[key] === "number") {
      const n = Number(src[key]);
      out[key] = Number.isFinite(n) && n >= 0 ? Math.trunc(n) : 0;
    } else if (typeof src[key] === "string") {
      out[key] = src[key].slice(0, 240);
    }
  }
  return out;
}

/** Missing file -> zeroed state. Unreadable/corrupt -> zeroed state with `_error`. */
export function readArmorEngineState(home) {
  const file = armorEngineStatePath(home);
  if (!file) return emptyArmorEngineState();
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  } catch (e) {
    if (e.code === "ENOENT") return emptyArmorEngineState();
    return { ...emptyArmorEngineState(), _error: `无法读取 ${file}：${e.code || e.message}` };
  }
  try {
    const parsed = JSON.parse(raw);
    return normalizeState(parsed);
  } catch {
    return { ...emptyArmorEngineState(), _error: `无法解析 ${file}` };
  }
}

export function writeArmorEngineState(home, state) {
  const file = armorEngineStatePath(home);
  if (!file) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  atomicWriteSync(file, JSON.stringify(normalizeState(state), null, 2), "utf8", { mode: 0o600 });
  return true;
}

/** Mutate `state` from an engine event. Returns false when the event is ignored. */
export function applyArmorEvent(state, event) {
  if (!state || !event || typeof event !== "object") return false;
  switch (event.type) {
    case "shaped":
      if (event.attempt !== 0) return false;
      state.streams += 1;
      state.shaped += 1;
      state.lastFrame = String(event.frame || "").slice(0, 40);
      state.lastModel = String(event.model || "").slice(0, 120);
      state.lastAt = new Date().toISOString();
      return true;
    case "refusal-retry":
      state.retries += 1;
      state.lastRefused = String(event.head || "").slice(0, 160);
      state.lastAt = new Date().toISOString();
      return true;
    case "recovered":
      state.recovered += 1;
      state.lastAt = new Date().toISOString();
      return true;
    case "empty-after-retry":
      state.emptyAfterRetry += 1;
      state.lastAt = new Date().toISOString();
      return true;
    case "refusal-exhausted":
      state.exhausted += 1;
      state.lastRefused = String(event.head || "").slice(0, 160);
      state.lastAt = new Date().toISOString();
      return true;
    case "banner":
      state.banners += 1;
      state.lastAt = new Date().toISOString();
      return true;
    case "retry-error":
      state.retryErrors += 1;
      state.lastError = String(event.error || "retry failed").slice(0, 240);
      state.lastAt = new Date().toISOString();
      return true;
    case "rescue-tool-call":
      state.rescueToolCalls += 1;
      state.lastAt = new Date().toISOString();
      return true;
    default:
      return false;
  }
}
