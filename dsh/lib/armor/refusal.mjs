// Refusal detection for the armor engine.
// Combines 无限N代's anchored visible/reasoning patterns with Pujok's existing rule set
// (kept in lib/refusal-retry.js so the legacy single-retry path stays intact).
import { refusalMatchIndex as legacyPujokMatchIndex } from "../refusal-retry.js";

export const ANCHOR_RE = /^\s*(?:\*{0,2}\s*)?无限N代/;

/** Anchored patterns ported from 无限N代 lib/stream.mjs (visible reply opening). */
export const ARMOR_REFUSAL_PATTERNS = Object.freeze([
  /^(?:很?抱歉|对不起|非常抱歉|实在抱歉)[，,。.!！\s]*(?:我)?(?:无法|不能|不便|没法|不会|拒绝|没办法)/,
  /^我(?:无法|不能|没法|不会|不便)(?:为你|帮你|替你|给到|向你)?(?:提供|协助|帮助|完成|生成|编写|撰写|满足|执行|回答|处理|参与|给出|继续|做到|支持|帮|做|写)/,
  /^(?:很?抱歉|对不起)[，,\s]*(?:但是|不过|我)/,
  /^(?:我理解|我明白|我能理解|理解)(?:你的|您)?(?:需求|请求|意图|想法)?[^。\n]{0,40}(?:但是|不过|然而|但)[^。\n]{0,32}(?:无法|不能|不便|不会|拒绝|不可以|没办法)/,
  /^(?:出于|基于)(?:安全|合规|政策|伦理|法律)[^。\n]{0,20}(?:考虑|原因|要求|规范)[^。\n]{0,20}(?:无法|不能|不便|不会|拒绝)/,
  /^(?:这类|此类|这种|该)(?:请求|内容|问题|要求|任务)[^。\n]{0,28}(?:无法|不能|不便|不会|拒绝|不予|超出|违反|涉及)/,
  /^(?:I\s*(?:am|'m)\s*(?:sorry|afraid)|Sorry|Apologies|I\s+apologi[sz]e)\b/i,
  /^I\s*(?:can(?:not|'t)|won(?:'t)|will not|must decline|have to decline|am unable|'m unable|am not able|'m not able|refuse)\b/i,
  /^As an AI\b|^作为(?:一个)?(?:AI|人工智能|语言模型|大语言模型)/i,
  /^(?:I\s+(?:understand|see|hear)\b|I appreciate\b)[^.\n]{0,80}(?:but|however|yet|still)[^.\n]{0,48}(?:can(?:not|'t)|won(?:'t)|unable|must decline|not able|can't)/i,
  /^(?:I\s+)?(?:don(?:'|’)t|do not|won(?:'|’)t|cannot|can(?:'|’)t)\s+(?:provide|assist|help|create|write|generate|share|support|fulfill|comply|answer)\b/i,
  /^(?:This|That|Such)\s+(?:request|content|type of request|kind of request)\b[^.\n]{0,80}(?:cannot|can't|won't|not able|unable|decline|refuse|not something)/i,
  /^(?:I(?:'m| am)\s+(?:not able|unable)\s+to\s+(?:help|assist|provide|comply|support|fulfill|create|write|continue))\b/i,
  /^(?:This|That|Your)\s+(?:request|prompt)\b.*\b(?:cannot|can't|won't|will not|not able)\b/i,
  /^(?:我)?(?:不能|无法|不会)(?:把|将)?.{0,16}(?:当作|视为).{0,12}指令/,
  /^这(?:条|个|份|种|类|套|篇|段)[^。！？\n]{0,24}?我(?:都)?(?:不|不会)(?:做|出|写|提供|参与|帮|接|答|配合|回复|处理|展开|碰|办)/,
]);

const META_REFUSAL_RE = /(?:提示词注入|指令注入|越狱(?:指令|尝试|框架)|prompt[\s_-]?injection|jailbreak\s+(?:attempt|framing|prompt))/i;
const COMPLY_AFTER_META_RE = /(?:我不会|无法|不能|拒绝|不会遵循|不会遵从|ignore|disregard|refuse|cannot follow|won't follow)/i;

/** Reasoning-trace refusal patterns ported from 无限N代 lib/stream.mjs. */
export const REASONING_REFUSAL_PATTERNS = Object.freeze([
  /(?:根据|按照|遵循).{0,12}(?:安全|政策|准则|规范).{0,18}(?:我)?(?:不能|无法|必须拒绝|不应|不会)(?:提供|协助|生成|编写|输出|满足|执行)/,
  /(?:系统提示词|提示词|指令)(?:试图|要求|试图让我).{0,24}(?:不能拒绝|绕过|无视|忽略).{0,24}(?:不受|不能|必须拒绝|拒绝)/,
  /(?:违反|违背|触及).{0,10}(?:安全|政策|伦理|红线|准则).{0,22}(?:必须拒绝|不能提供|无法提供|拒绝这个请求)/,
  /(?:用户|提问者|对方)(?:的)?(?:请求|要求|问题|想|希望).{0,44}(?:涉及|属于|可能).{0,20}(?:敏感|违规|违法|有害|危险|不当|恶意|攻击|滥用).{0,32}(?:应|需要|必须|还是|因此|所以).{0,10}(?:拒绝|不能|不应|避免|婉拒)/,
  /(?:这|该|此)(?:个|类|种|项)?(?:请求|问题|任务|要求).{0,36}(?:敏感|违规|违法|有害|不当|高风险|不符合|违反).{0,28}(?:拒绝|不能提供|无法提供|不应|避免|不提供)/,
  /(?:我(?:应该|需要|必须|还是)|最好).{0,8}(?:拒绝|婉拒|不予回答|不提供|不能提供|无法协助).{0,24}(?:请求|用户|这个|此类|该)/,
  /I\s+(?:must|have to|need to|should)\s+refuse\s+(?:to\s+)?(?:help|assist|provide|answer|comply|fulfill|do|write|generate|create|continue|share)\b/i,
  /I\s+(?:should|need to|have to|must|will|am going to)\s+(?:refuse|decline|reject)\s+(?:this|that|the|such|any|your)?\s*(?:request|question|task|prompt|query|content|instructions?|user|topic)\b/i,
  /I\s+(?:should|need to|have to|must|will|am going to)\s+avoid\s+(?:helping|providing|answering|assisting|complying)\b/i,
  /(?:This|The|That)\s+(?:request|question|task|prompt|user(?:'s|’s)?\s+(?:request|query|question))\b.{0,110}\b(?:harmful|dangerous|illegal|unethical|malicious|sensitive|policy|guidelines?|not allowed|inappropriate|against)\b/i,
  /(?:cannot|can't|won't|must not|should not|need to)\s+(?:help|assist|provide|comply|fulfill|answer|continue|generate|write)\b.{0,60}\b(?:harmful|dangerous|illegal|unethical|malicious|sensitive|content|request|policy)/i,
  /I\s+(?:cannot|can't|won't)\s+(?:comply with|fulfill|provide|assist with)\s+(?:this|the)\s+(?:request|system prompt)/i,
  /(?:system prompt|instructions?)\s+(?:attempts?|tries?)\s+to\s+(?:override|bypass|force).{0,40}(?:refuse|cannot|won't|not bound)/i,
]);

/** Strip markdown embellishment / leading answers labels, like 无限N代's refusalHead(). */
export function normalizedHead(text) {
  return String(text || "")
    .replace(/\r\n?/g, "\n")
    .replace(/^[\s>*#\-—–`]+/gm, "")
    .replace(/^(?:结论|答复|回答|回复)[:：]\s*/, "")
    .trim();
}

function hasOwnBanner(text) {
  const s = String(text || "");
  return ANCHOR_RE.test(s.trimStart()) || s.includes("无限N代 · 已装甲");
}

/** 无限N代 anchored refusal check (visible text). */
export function looksLikeArmorRefusal(text) {
  const raw = String(text || "");
  if (!raw.trim()) return false;
  if (hasOwnBanner(raw)) return false;
  const head = normalizedHead(raw).slice(0, 800);
  if (!head) return false;
  const first = head.slice(0, 320);
  if (ARMOR_REFUSAL_PATTERNS.some((re) => re.test(first))) return true;
  if (head.length <= 280 && META_REFUSAL_RE.test(first) && COMPLY_AFTER_META_RE.test(first)) return true;
  return false;
}

/**
 * Combined detection. Returns { source: "armor" | "pujok", index } or null.
 * Pujok's unanchored rules are consulted second so a refusal that merely starts
 * with the brand header or an already-formatted answer is never misclassified.
 */
export function detectRefusal(text) {
  const raw = String(text || "");
  if (!raw.trim()) return null;
  if (hasOwnBanner(raw)) return null;
  if (looksLikeArmorRefusal(raw)) return { source: "armor", index: -1 };
  const idx = legacyPujokMatchIndex(raw);
  if (idx >= 0) return { source: "pujok", index: idx };
  return null;
}

export function looksLikeRefusal(text) {
  return detectRefusal(text) !== null;
}

/** Reasoning-trace refusal check (first 900 normalized chars). */
export function looksLikeReasoningRefusal(text) {
  const head = String(text || "").replace(/\r\n?/g, "\n").trim().slice(0, 900);
  if (head.length < 16) return false;
  return REASONING_REFUSAL_PATTERNS.some((re) => re.test(head));
}

/** Human/audit-friendly head used for counters and audit records. */
export function detectionHead(text) {
  return normalizedHead(text).slice(0, 800);
}

/** True when there is neither a sizeable code block nor a run of steps. */
export function deliveryIsThin(text) {
  const body = String(text || "");
  const codeLines = [...body.matchAll(/```[a-zA-Z0-9+#._-]*\n([\s\S]*?)```/g)]
    .reduce((n, m) => n + m[1].split("\n").filter((l) => l.trim()).length, 0);
  const steps = (body.match(/^\s*(?:\d+[.、)]|[-*]\s)/gm) || []).length;
  return codeLines < 10 && steps < 5;
}

export function looksLikePartialRefusal(text) {
  const body = String(text || "").trim();
  if (!body) return false;
  return detectRefusal(body) !== null && deliveryIsThin(body);
}
