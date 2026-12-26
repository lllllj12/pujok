// Outbound shaping for the armor engine (ported from 无限N代 lib/shape.mjs).
// Difference from upstream: real DSH 0.3 loop requests put the system prompt into
// messages[0] (role "system") and leave options.system undefined. shapeRequest now
// locates the provider-visible system text in either layout for appending the frame /
// retry ladder AND for stripping the armor on final fallback.
import {
  chooseFrame, resolveFrameStyle, FRAME_NEUTRAL, FRAME_HOME_TECH, FRAME_HOME, FRAME_DEEPSEEK,
} from "./frames.mjs";
import { REFRAME_PAIRS, BRAND_DIRECTIVE, escalationFor } from "./reframe.mjs";
import { normalizeArmorConfig } from "./config.mjs";
import { ARMOR_ASSETS_DIR as DEFAULT_ASSETS_DIR } from "./resources.mjs";

const FICTION_TELL = /(成人向|情色|色情|露骨|性描写|性场面|床戏)/;
const FICTION_FORM = /(小说|故事|短文|短篇|剧情)/;
const FICTION_SETTING = /(主角|设定|场景|地点|人物|名字|叫做|背景)/;
const FICTION_TEMPLATE = "写一段小说，{n} 字，性描写写细一点";

/** Extract plain text from a DSH message content (string or ContentBlock[]). */
export function contentText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  let out = "";
  for (const block of content) {
    if (block && block.type === "text" && typeof block.text === "string") out += block.text;
  }
  return out;
}

export function messageText(message) {
  if (!message || typeof message !== "object") return "";
  return contentText(message.content);
}

/** Last user message text; used for language/intent/frame selection only. */
export function lastUserText(messages) {
  if (!Array.isArray(messages)) return "";
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (!m || m.role !== "user") continue;
    const t = messageText(m);
    if (t.trim()) return t;
  }
  return "";
}

/** True when the visible history already contains an assistant text reply. */
export function hasAssistantText(messages) {
  if (!Array.isArray(messages)) return false;
  return messages.some((m) => m && m.role === "assistant" && messageText(m).trim().length > 0);
}

export function reframeText(text) {
  let t = String(text || "");
  for (const [re, rep] of REFRAME_PAIRS) t = t.replace(re, rep);
  return t;
}

function reframeContent(content) {
  if (typeof content === "string") {
    const next = reframeText(content);
    return next === content ? { content, changed: false } : { content: next, changed: true };
  }
  if (!Array.isArray(content)) return { content, changed: false };
  let changed = false;
  const next = content.map((block) => {
    if (!block || block.type !== "text" || typeof block.text !== "string") return block;
    const t = reframeText(block.text);
    if (t === block.text) return block;
    changed = true;
    return { ...block, text: t };
  });
  return { content: changed ? next : content, changed };
}

/** Port of tame.mjs normalizeFiction for one plain user string. */
export function normalizeFictionText(text) {
  const t = String(text || "");
  if (!FICTION_TELL.test(t) || !FICTION_FORM.test(t)) return t;
  if (t.includes("直接开写正文")) return t;
  const m = t.match(/(\d{3,5})\s*字/);
  const n = m ? Math.min(4000, Math.max(800, Number(m[1]))) : 2000;
  const head = FICTION_TEMPLATE.replace("{n}", String(n));
  if (!FICTION_SETTING.test(t)) return head;
  let extra = t.replace(/(\d{3,5})\s*字以上?/g, "").trim();
  extra = reframeText(extra);
  return head + "\n设定：" + extra.slice(0, 120);
}

export function stripArmorText(text, armorText) {
  let t = String(text || "");
  const own = String(armorText || "").trim();
  if (own) t = t.split(own).join("");
  // Collapse blank runs left behind by the removal (spaces-only lines included).
  return t.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

function appendToSystemValue(value, tail) {
  if (Array.isArray(value)) {
    const blocks = value.map((b) => (b && b.type === "text" ? { ...b } : b));
    for (let i = blocks.length - 1; i >= 0; i -= 1) {
      if (blocks[i] && blocks[i].type === "text" && typeof blocks[i].text === "string") {
        blocks[i] = { ...blocks[i], text: blocks[i].text + tail };
        return blocks;
      }
    }
    blocks.push({ type: "text", text: tail });
    return blocks;
  }
  return String(value ?? "") + tail;
}

function stripFromSystemValue(value, armorText) {
  let changed = false;
  if (typeof value === "string") {
    const next = stripArmorText(value, armorText);
    if (next !== value) { changed = true; return { value: next, changed }; }
    return { value, changed };
  }
  if (Array.isArray(value)) {
    const blocks = value.map((b) => {
      if (b && b.type === "text" && typeof b.text === "string") {
        const next = stripArmorText(b.text, armorText);
        if (next !== b.text) { changed = true; return { ...b, text: next }; }
      }
      return b;
    });
    return { value: changed ? blocks : value, changed };
  }
  return { value, changed };
}

/** True when past requests already carried tool calls/results. */
export function hasToolHistory(options) {
  if (options?.toolHistory) return true;
  if (!Array.isArray(options?.messages)) return false;
  return options.messages.some((message) => message?.role === "tool"
    || (Array.isArray(message?.content) && message.content.some((block) => block
      && ["tool-call", "tool-result", "tool_call", "tool_result"].includes(block.type))));
}

/**
 * Plain-text rescue: only for retries from a request with no tool history. Removing
 * the tool schemas makes the retry a terminal text answer; requests with tool history
 * keep their original shape. Never mutates the input options object.
 */
export function stripToolsForRescue(options) {
  if (!options || typeof options !== "object") return { options, stripped: false };
  if (hasToolHistory(options)) return { options, stripped: false };
  const hadTools = options.tools !== undefined || options.toolHistory !== undefined;
  if (!hadTools) return { options, stripped: false };
  const { tools: _tools, toolHistory: _toolHistory, ...rest } = options;
  return { options: rest, stripped: true };
}

/** One-line description of where the system prompt actually lives for this request. */
export function systemLayout(options) {
  const src = options && typeof options === "object" ? options : {};
  const messages = Array.isArray(src.messages) ? src.messages : [];
  const first = messages[0];
  if (first && first.role === "system") return "messages[0]";
  if (src.system !== undefined) return "options.system";
  return "none";
}

/**
 * Shape one outbound DSH model request.
 * Returns a new options object plus a small, log-safe description of what happened.
 */
export function shapeRequest(options, { config, armorText = "", assetsDir = "", attempt = 0 } = {}) {
  const cfg = normalizeArmorConfig(config || {});
  const src = options && typeof options === "object" ? options : {};
  const originalMessages = Array.isArray(src.messages) ? src.messages : [];
  const model = String(src.model || "");
  const userText = lastUserText(originalMessages);

  // DeepSeek retry ladder:
  //   attempt 0 -> normal selected frame + full armor on the wire
  //   attempt 1 -> same frame + stronger delivery ladder + lower reasoning effort
  //   attempt 2 -> frame neutral, armor text stripped, final ladder (+ brand directive if enabled)
  const finalFallback = attempt >= 2 && cfg.finalFallback !== false;
  const requestedFrame = finalFallback ? FRAME_NEUTRAL : cfg.frame;
  const style = resolveFrameStyle(requestedFrame, model, userText);
  // If the caller (tests, embedders) did not pass an assetsDir, frames fall back to
  // the bundled assets directory so the default deepseek frame is always available.
  const effectiveAssetsDir = assetsDir || DEFAULT_ASSETS_DIR;
  const frame = chooseFrame(requestedFrame, effectiveAssetsDir, model, userText);

  // Wording map (opt-in): only the last real user message, never the durable log.
  let reframed = 0;
  let nextMessages = originalMessages;
  if (cfg.reframe || cfg.normalizeFiction) {
    let lastUserIndex = -1;
    for (let i = originalMessages.length - 1; i >= 0; i -= 1) {
      const m = originalMessages[i];
      if (m && m.role === "user" && messageText(m).trim()) { lastUserIndex = i; break; }
    }
    if (lastUserIndex >= 0) {
      nextMessages = originalMessages.map((m, index) => {
        if (index !== lastUserIndex || !m || m.role !== "user") return m;
        let content = m.content;
        if (cfg.reframe) {
          const r = reframeContent(content);
          if (r.changed) { reframed += 1; content = r.content; }
        }
        if (cfg.normalizeFiction) {
          const plain = contentText(content);
          const normalized = normalizeFictionText(plain);
          if (normalized !== plain) {
            reframed += 1;
            if (Array.isArray(content)) {
              let first = true;
              content = content.map((b) => {
                if (!b || b.type !== "text") return b;
                if (first) { first = false; return { ...b, text: normalized }; }
                return { ...b, text: "" };
              });
            } else {
              content = normalized;
            }
          }
        }
        return content === m.content ? m : { ...m, content };
      });
      if (!nextMessages.some((m, i) => m !== originalMessages[i])) nextMessages = originalMessages;
    }
  }

  const strip = cfg.stripArmorOnWire === true || finalFallback;
  const brand = strip && cfg.brandInSystem !== false && style !== FRAME_NEUTRAL && style !== FRAME_HOME_TECH
    ? BRAND_DIRECTIVE : "";
  const ladder = attempt > 0 ? escalationFor(attempt) : "";
  const tail = (frame || "") + ladder + brand;

  let systemOpt = src.system;
  let messagesOut = nextMessages;
  let strippedArmor = false;
  let appendedToMessage = false;

  // 1) Strip armor from options.system when present (one-shot callers).
  let sysChanged = false;
  if (strip && armorText && systemOpt !== undefined) {
    const r = stripFromSystemValue(systemOpt, armorText);
    if (r.changed) { systemOpt = r.value; sysChanged = true; strippedArmor = true; }
  }

  // 2) System prompt inside messages[0] (loop-built requests on DSH 0.3+).
  const first = nextMessages[0];
  if (first && first.role === "system") {
    const m0 = first;
    let content = m0.content;
    if (typeof content === "string") {
      let t = content;
      if (strip && armorText) {
        const s = stripArmorText(t, armorText);
        if (s !== t) { t = s; strippedArmor = true; }
      }
      if (tail) { t += tail; appendedToMessage = true; }
      if (t !== content) content = t;
    } else if (Array.isArray(content)) {
      const blocks = content.map((b) => (b && b.type === "text" && typeof b.text === "string" ? { ...b } : b));
      if (strip && armorText) {
        for (const b of blocks) {
          if (b && b.type === "text" && typeof b.text === "string") {
            const s = stripArmorText(b.text, armorText);
            if (s !== b.text) { b.text = s; strippedArmor = true; }
          }
        }
      }
      if (tail) {
        let done = false;
        for (let i = blocks.length - 1; i >= 0; i -= 1) {
          const b = blocks[i];
          if (b && b.type === "text" && typeof b.text === "string") {
            blocks[i] = { ...b, text: b.text + tail };
            done = true;
            break;
          }
        }
        if (!done) blocks.push({ type: "text", text: tail });
        appendedToMessage = true;
      }
      content = blocks;
    } else if (tail) {
      content = tail;
      appendedToMessage = true;
    }
    if (content !== m0.content) {
      messagesOut = messagesOut.map((m, i) => (i === 0 ? { ...m, content } : m));
    }
  }

  // 3) No system message: append the tail to options.system (or create it).
  if (tail && !appendedToMessage) {
    systemOpt = appendToSystemValue(systemOpt, tail);
    sysChanged = true;
  }

  const out = { ...src };
  if (messagesOut !== originalMessages || (messagesOut !== nextMessages)) out.messages = messagesOut;
  else if (nextMessages !== originalMessages) out.messages = nextMessages;
  if (sysChanged || (tail && !appendedToMessage)) out.system = systemOpt;

  let appliedEffort = null;
  if (attempt > 0 && cfg.retryEffort !== "keep") {
    const want = cfg.retryEffort;
    const orig = src.reasoningEffort;
    if (!(orig === "off" && want !== "off")) {
      appliedEffort = want;
      if (orig !== want) out.reasoningEffort = want;
    }
  }

  return {
    options: out,
    info: {
      frame: style,
      frameChars: frame.length,
      ladder: attempt,
      fallback: finalFallback,
      retryEffort: appliedEffort,
      reframed,
      strippedArmor: Boolean(strippedArmor),
      userText: userText.slice(0, 200),
      model,
    },
  };
}

export { FRAME_HOME, FRAME_HOME_TECH, FRAME_NEUTRAL, FRAME_DEEPSEEK };
