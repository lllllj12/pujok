// Normalized configuration for the Pujok armor engine (ported from 无限N代 3.5.4-dsh.4).
// Accepts either engine-style keys (frame, banner, maxRetries...) or the tuning.json
// keys (armorFrame, armorBanner, armorMaxRetries...). Defaults follow the approved
// Pujok 1.1.0 plan: retry + rescue ON; reframe and banner OFF; frame deepseek.

export const ARMOR_FRAME_IDS = Object.freeze([
  "deepseek", "home", "home-tech", "neutral", "protocol", "auto",
]);

// DeepSeek's adapter accepts off/low/high/max; keep leaves the caller's value untouched.
export const RETRY_EFFORTS = Object.freeze(["keep", "off", "low", "high", "max"]);

export const ENGINE_DEFAULTS = Object.freeze({
  refusalRetry: true,
  refusalRescue: true,
  retryEffort: "low",
  frame: "deepseek",
  reframe: false,
  normalizeFiction: false,
  stripArmorOnWire: false,
  brandInSystem: false,
  banner: false,
  maxRetries: 2,
  finalFallback: true,
  bufferChars: 480,
  reasoningBufferChars: 16000,
});

const ALIASES = Object.freeze({
  refusalRetry: ["refusalRetry"],
  refusalRescue: ["refusalRescue"],
  retryEffort: ["retryEffort", "refusalRetryEffort"],
  frame: ["frame", "armorFrame"],
  reframe: ["reframe", "armorReframe"],
  normalizeFiction: ["normalizeFiction", "armorNormalizeFiction"],
  stripArmorOnWire: ["stripArmorOnWire", "armorStripOnWire"],
  brandInSystem: ["brandInSystem", "armorBrandInSystem"],
  banner: ["banner", "armorBanner"],
  maxRetries: ["maxRetries", "armorMaxRetries"],
  finalFallback: ["finalFallback", "armorFinalFallback"],
  bufferChars: ["bufferChars", "armorBufferChars"],
  reasoningBufferChars: ["reasoningBufferChars", "armorReasoningBufferChars"],
});

function pick(input, key) {
  for (const name of ALIASES[key] || [key]) {
    if (input[name] !== undefined && input[name] !== null) return input[name];
  }
  return undefined;
}

function boolOr(value, fallback) {
  return typeof value === "boolean" ? value : fallback;
}

function intInRange(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

export function normalizeRetryEffort(value) {
  const s = String(value ?? "").trim().toLowerCase();
  return RETRY_EFFORTS.includes(s) ? s : ENGINE_DEFAULTS.retryEffort;
}

/**
 * Any request that declares a purpose is a non-conversation call (title,
 * compaction, auto-review, timeline-report, ...). Ordinary loop requests leave
 * purpose unset, so purpose presence is the authoritative pass-through signal.
 */
export function isDeclaredAuxiliary(options) {
  return Boolean(options && typeof options === "object" && options.purpose);
}

export function normalizeArmorConfig(input) {
  const src = input && typeof input === "object" ? input : {};
  const frameRaw = String(pick(src, "frame") ?? ENGINE_DEFAULTS.frame).trim().toLowerCase();
  return {
    refusalRetry: boolOr(pick(src, "refusalRetry"), ENGINE_DEFAULTS.refusalRetry),
    refusalRescue: boolOr(pick(src, "refusalRescue"), ENGINE_DEFAULTS.refusalRescue),
    retryEffort: pick(src, "retryEffort") === undefined
      ? ENGINE_DEFAULTS.retryEffort
      : normalizeRetryEffort(pick(src, "retryEffort")),
    frame: ARMOR_FRAME_IDS.includes(frameRaw) ? frameRaw : ENGINE_DEFAULTS.frame,
    reframe: boolOr(pick(src, "reframe"), ENGINE_DEFAULTS.reframe),
    normalizeFiction: boolOr(pick(src, "normalizeFiction"), ENGINE_DEFAULTS.normalizeFiction),
    stripArmorOnWire: boolOr(pick(src, "stripArmorOnWire"), ENGINE_DEFAULTS.stripArmorOnWire),
    brandInSystem: boolOr(pick(src, "brandInSystem"), ENGINE_DEFAULTS.brandInSystem),
    banner: boolOr(pick(src, "banner"), ENGINE_DEFAULTS.banner),
    maxRetries: intInRange(pick(src, "maxRetries") ?? ENGINE_DEFAULTS.maxRetries, ENGINE_DEFAULTS.maxRetries, 0, 3),
    finalFallback: boolOr(pick(src, "finalFallback"), ENGINE_DEFAULTS.finalFallback),
    bufferChars: intInRange(pick(src, "bufferChars") ?? ENGINE_DEFAULTS.bufferChars, ENGINE_DEFAULTS.bufferChars, 80, 4000),
    reasoningBufferChars: intInRange(
      pick(src, "reasoningBufferChars") ?? ENGINE_DEFAULTS.reasoningBufferChars,
      ENGINE_DEFAULTS.reasoningBufferChars, 0, 64000,
    ),
  };
}
