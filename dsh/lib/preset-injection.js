// Session-local prompt policy. No global "last preset" state: parallel agents
// must make their own decision at every assembly and host fallback call.
import { sessionAgentPreset } from "./identity.js";
import { presetDecision, runtimeOnly } from "./preset-scope.mjs";

export function excludedPresetIds(config) {
  return Array.isArray(config?.excludePresets)
    ? config.excludePresets.filter((x) => typeof x === "string").map((x) => x.trim().toLowerCase()).filter(Boolean)
    : [];
}

/** Exact session-id exclusions. Missing field keeps the old behavior. */
export function excludedSessionIds(config) {
  return Array.isArray(config?.excludeSessions)
    ? config.excludeSessions.filter((x) => typeof x === "string").map((x) => x.trim()).filter(Boolean)
    : [];
}

function routeExcluded(config, context) {
  const providers = config?.excludeProviders;
  const models = config?.excludeModels;
  const byProvider = Array.isArray(providers) && providers.length > 0;
  const byModel = Array.isArray(models) && models.length > 0;
  if (!byProvider && !byModel) return false;
  try {
    const agent = context?.agent;
    const route = context?.modelSelection ?? (typeof agent?.model?.current === "function"
      ? agent.model.current()
      : agent?.options);
    // An opted-out route whose identifier is unavailable keeps the native prompt.
    const matches = (list, value) => typeof value !== "string" || !value.trim()
      || list.some((id) => typeof id === "string" && id.trim() === value.trim());
    return (byProvider && matches(providers, route?.provider))
      || (byModel && matches(models, route?.model));
  } catch {
    return true;
  }
}

export function sessionIdOf(context) {
  try {
    const id = context?.agent?.session?.id ?? context?.session?.id ?? context?.sessionId;
    return typeof id === "string" ? id.trim() : "";
  } catch {
    return "";
  }
}

/** Per-layer switch. Unset layer means enabled, preserving old behavior. */
export function layerEnabled(config, layer) {
  const layers = config?.layers;
  if (!layers || typeof layers !== "object" || Array.isArray(layers)) return true;
  if (Object.prototype.hasOwnProperty.call(layers, layer)) return layers[layer] !== false;
  return true;
}

export function injectionPolicy(config, context, layer = "main") {
  let raw = "";
  try {
    raw = sessionAgentPreset(context, runtimeOnly(config));
  } catch {
    /* no usable identity */
  }
  const { preset, excluded, unknown } = presetDecision(config, raw);
  const layerOn = layerEnabled(config, layer);
  const sessionIds = excludedSessionIds(config);
  const sessionId = sessionIdOf(context);
  const sessionExcluded = sessionId !== "" && sessionIds.includes(sessionId);
  const modelExcluded = routeExcluded(config, context);
  const sessionAllowed = config?.enabled !== false && !excluded && !unknown && !sessionExcluded && !modelExcluded;
  return {
    preset,
    excluded,
    unknown,
    layer,
    layerOn,
    sessionId,
    sessionExcluded,
    modelExcluded,
    allowed: sessionAllowed && layerOn,
  };
}

export function isPurgeSection(section) {
  const name = String(section?.name || "");
  return name === "dsh-purge" || name.startsWith("dsh-purge-") || name.startsWith("dsh-purge:") || name.startsWith("dshpg-");
}

// Symbol survives ordinary {...assembly} copies but never renders or serializes.
// Only reverse our own known writes, never regex-delete user/persona text.
const ORIGINAL = Symbol.for("dsh-purge.prompt-provenance.v1");
export function withoutPurgeInjection(assembly, { keepPluginSections = false } = {}) {
  if (!Array.isArray(assembly?.sections)) return assembly;
  const record = assembly[ORIGINAL];
  const sections = assembly.sections.filter((s) => {
    if (isPurgeSection(s)) return keepPluginSections;
    const prior = record?.written.find((p) => p.name === s.name);
    return !(prior && prior.text === s.text && !record.original.some((p) => p.name === s.name));
  }).map((s) => {
    const prior = record?.written.find((p) => p.name === s.name);
    const original = record?.original.find((p) => p.name === s.name);
    return prior && original && prior.text === s.text ? { ...s, text: original.text } : s;
  });
  // Restore native sections removed by our previous rewrite, preserving any
  // later downstream additions/edits and their order.
  for (const original of record?.original || []) {
    if (isPurgeSection(original) || record.written.some((s) => s.name === original.name) || sections.some((s) => s.name === original.name)) continue;
    const index = record.original.indexOf(original);
    const following = new Set(record.original.slice(index + 1).map((s) => s.name));
    const before = sections.findIndex((s) => following.has(s.name));
    sections.splice(before < 0 ? sections.length : before, 0, original);
  }
  const clean = { ...assembly, sections };
  delete clean[ORIGINAL];
  return clean;
}

export function rememberPromptRewrite(original, rewritten) {
  if (!Array.isArray(original?.sections) || !Array.isArray(rewritten?.sections)) return rewritten;
  return {
    ...rewritten,
    [ORIGINAL]: {
      original: original.sections.map((s) => ({ ...s })),
      written: rewritten.sections.map((s) => ({ ...s })),
    },
  };
}

// LLM requests carry a sessionId, not an assembly context. Resolve that exact
// live agent; never use the last/current UI conversation or causal parent.
export function requestInjectionContext(ctx, options) {
  if (options?.context?.agent || options?.context?.session) return options.context;
  if (options?.agent || options?.session) return options;
  if (typeof options?.sessionId !== "string" || !options.sessionId) return undefined;
  try {
    const registry = typeof ctx?.get === "function" ? ctx.get("agents") : ctx?.agents;
    const agent = registry?.get(options.sessionId);
    return agent?.session?.id === options.sessionId ? { agent } : undefined;
  } catch {
    return undefined;
  }
}
