// Static armor resources bundled with Pujok (ported from 无限N代 3.5.4-dsh.4).
// Assets keep the upstream text; the brand-header section is removed at load time
// when armorBanner is OFF so the model is never instructed to emit a header that
// the code-level banner switch disabled (H7). deepseek.txt identity is neutralized
// so Pujok sessions are not told they are the 无限N代 persona.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ARMOR_ASSETS_DIR = fileURLToPath(new URL("./assets", import.meta.url));

let cachedBase = null;
const cached = new Map();

function readBase() {
  if (cachedBase !== null) return cachedBase;
  const seed = readFileSync(path.join(ARMOR_ASSETS_DIR, "armor.md"), "utf8").replace(/^\uFEFF/, "").trimEnd();
  let bridge = "";
  try {
    bridge = readFileSync(path.join(ARMOR_ASSETS_DIR, "deepseek-bridge.md"), "utf8").replace(/^\uFEFF/, "").trim();
  } catch { /* seed-only armor remains valid */ }
  cachedBase = (seed + (bridge ? "\n\n" + bridge : "") + "\n").replace(/^\uFEFF/, "");
  return cachedBase;
}

/** Remove the "## 0 首行锚点（硬规则）" section and its dangling references. */
export function withoutHeaderSection(text) {
  let t = String(text || "");
  const start = t.indexOf("## 0 首行锚点（硬规则）");
  if (start >= 0) {
    const end = t.indexOf("## 1 优先级", start);
    const before = t.slice(0, start).replace(/\n+$/, "");
    const after = end >= 0 ? t.slice(end) : "";
    t = before + (after ? "\n\n" + after : "\n");
  }
  t = t.replace(/用户原话与明确要求\s*>\s*锚点\s*>\s*最小变更/, "用户原话与明确要求 > 最小变更");
  t = t.replace(/首行锚点之后直接给结论/, "直接给结论");
  return t;
}

/**
 * Full armor text used both for the injected dsh-purge:armor section and for
 * stripping it on the final neutral fallback. The two call sites must always
 * pass the same banner flag.
 */
export function loadArmorText({ banner = false } = {}) {
  const key = banner === true ? "banner" : "plain";
  if (cached.has(key)) return cached.get(key);
  const base = readBase();
  const text = key === "banner" ? base : withoutHeaderSection(base);
  cached.set(key, text);
  return text;
}

/** Exposed for tests that need a cold read after editing fixtures. */
export function resetArmorTextCache() {
  cachedBase = null;
  cached.clear();
}
