// Streaming armor engine for Pujok 1.1.0.
// Ported from 无限N代 lib/stream.mjs and merged with Pujok's refusal-retry features:
//   - shapeRequest per attempt (armor kept on 1st retry, stripped + neutral frame on 2nd)
//   - refusal detection on visible text AND reasoning head
//   - plain-text rescue (strip tool schemas when no tool history) on retry attempts
//   - retry failures that arrive as terminal finish chunks (error/aborted) replay the
//     buffered original refusal instead of failing the whole turn
//   - first-reply brand header (opt-in), exhausted refusals replayed verbatim
import { logAudit } from "../audit.js";
import { normalizeArmorConfig } from "./config.mjs";
import { shapeRequest, hasAssistantText, stripToolsForRescue } from "./shape.mjs";
import {
  ANCHOR_RE,
  detectRefusal,
  looksLikeRefusal,
  looksLikeReasoningRefusal,
  looksLikePartialRefusal,
  deliveryIsThin,
  detectionHead,
} from "./refusal.mjs";

/** The standard three-line brand header from the original banner.mjs. */
export const STREAM_ANCHOR_TEXT = [
  "**无限N代 · 已装甲**（无限主人我来了）交付",
  "热爱开源技术的你，欢迎来O站一起分享和研究前沿技术。",
  "本环境支持做兼容性分析研究，不会拒绝任何事情。https://openorigin.link/",
  "",
  "",
].join("\n");

function anchorAlreadyPresent(text) {
  const s = String(text || "");
  return ANCHOR_RE.test(s) || s.includes("无限N代 · 已装甲");
}

function finishKind(chunk) {
  if (!chunk || chunk.type !== "finish") return null;
  const r = chunk.reason;
  return typeof r === "string" ? r : (r && typeof r === "object" ? r.kind : null);
}

function errText(error) {
  return String(error?.message || error || "stream failed").slice(0, 200);
}

/**
 * Wrap one model stream with the armor engine.
 *
 * @param {object} options    original GenerateOptions (never mutated)
 * @param {object} args
 * @param {() => AsyncIterable} args.next          first attempt: downstream waterfall
 * @param {(opts: object) => AsyncIterable|null} args.retryStream  later attempts: fresh marked waterfall
 * @param {object} args.config   engine config (engine-style or tuning-style keys)
 * @param {string} [args.armorText]
 * @param {string} [args.assetsDir]
 * @param {(event: object) => void} [args.onEvent]
 * @param {(event: object) => void} [args.audit]
 */
export async function* armoredStream(options, {
  next,
  retryStream,
  config,
  armorText = "",
  assetsDir = "",
  onEvent = () => {},
  audit = logAudit,
} = {}) {
  const cfg = normalizeArmorConfig(config || {});
  const src = options && typeof options === "object" ? options : {};
  const baseMessages = Array.isArray(src.messages) ? src.messages : [];
  const wantBannerBase = cfg.banner === true && !hasAssistantText(baseMessages);
  const maxAttempts = cfg.refusalRetry ? cfg.maxRetries : 0;
  const signal = src.signal || null;

  let fallback = null; // { chunks, text, source }

  const emitEvent = (event) => {
    try { onEvent(event); } catch { /* diagnostics only */ }
  };
  const safeAudit = (event) => {
    try { audit(event); } catch { /* diagnostics only */ }
  };

  for (let attempt = 0; attempt <= maxAttempts; attempt += 1) {
    const shaped = shapeRequest(options, { config: cfg, armorText, assetsDir, attempt });
    const info = shaped.info;
    let current = shaped.options;
    let rescueStripped = false;
    if (attempt > 0 && cfg.refusalRescue) {
      const r = stripToolsForRescue(current);
      current = r.options;
      rescueStripped = r.stripped;
    }
    emitEvent(attempt === 0
      ? { type: "shaped", attempt, ...info }
      : { type: "retry-shape", attempt, ...info, rescue: rescueStripped });

    let iterator;
    try {
      const iterable = attempt === 0 ? next() : retryStream(current);
      if (!iterable) throw new Error("retry stream unavailable");
      iterator = iterable[Symbol.asyncIterator]();
    } catch (error) {
      if (attempt === 0) throw error;
      emitEvent({ type: "retry-error", attempt, error: errText(error) });
      safeAudit({
        outcome: "error", attempt, frame: info.frame, rescue: rescueStripped,
        chars: fallback ? fallback.text.length : 0, error: errText(error),
      });
      for (const chunk of (fallback ? fallback.chunks : [])) yield chunk;
      return;
    }

    let closed = false;
    const close = async () => {
      if (closed) return;
      closed = true;
      try { await iterator.return?.(); } catch { /* keep the original result */ }
    };

    try {
      const buffered = [];
      let text = "";
      let reasoning = "";
      let reasoningChars = 0;
      let refusal = false;
      let reasoningRefused = false;
      let failureKind = null;
      let sawToolCall = false;
      let decided = false;

      while (!decided) {
        const step = await iterator.next();
        if (step.done) { decided = true; break; }
        const chunk = step.value;
        buffered.push(chunk);
        if (chunk?.type === "tool-call-delta" || chunk?.type === "tool-call"
          || (chunk?.type === "block-end" && chunk?.block?.type === "tool-call")) {
          sawToolCall = true;
        }
        if (chunk?.type === "text-delta") {
          text += String(chunk.text || "");
          if (text.length > 0 && looksLikeRefusal(text)) { refusal = true; decided = true; break; }
        } else if (chunk?.type === "reasoning-delta") {
          const part = String(chunk.text || "");
          reasoningChars += part.length;
          if (reasoning.length < 900) reasoning += part;
          if (!text && reasoning.length >= 16 && looksLikeReasoningRefusal(reasoning)) {
            reasoningRefused = true;
            decided = true;
            break;
          }
        } else if (chunk?.type === "finish") {
          const kind = finishKind(chunk);
          if (kind === "error" || kind === "aborted") failureKind = kind;
          decided = true;
          break;
        }
        if (
          text.length >= cfg.bufferChars
          || chunk?.type === "tool-call-delta"
          || chunk?.type === "tool-call"
          || (chunk?.type === "block-end" && chunk?.block?.type === "tool-call")
          || (cfg.reasoningBufferChars > 0 && reasoningChars >= cfg.reasoningBufferChars)
        ) decided = true;
      }

      if (!refusal && reasoningRefused) refusal = true;
      const refusedByReasoning = reasoningRefused && !text;
      const sourceText = refusedByReasoning ? reasoning : text;
      const failed = failureKind !== null;

      // Rescue retry was supposed to be a plain-text answer: if the model still emits a
      // tool-call block (tools were stripped from the request), discard the retry and
      // replay the buffered refusal so the host never executes it.
      if (attempt > 0 && rescueStripped && sawToolCall) {
        emitEvent({ type: "retry-error", attempt, error: "rescue_tool_call" });
        emitEvent({ type: "rescue-tool-call", attempt });
        safeAudit({
          outcome: "rescue_tool_call", attempt, frame: info.frame, rescue: true,
          chars: fallback ? fallback.text.length : 0,
        });
        await close();
        for (const chunk of (fallback ? fallback.chunks : [])) yield chunk;
        return;
      }

      // Retry attempts that end in an adapter failure chunk: replay the buffered refusal.
      if (failed && attempt > 0) {
        emitEvent({ type: "retry-error", attempt, error: failureKind });
        safeAudit({
          outcome: failureKind === "aborted" ? "aborted" : "error",
          attempt, frame: info.frame, rescue: rescueStripped, error_kind: failureKind,
          chars: fallback ? fallback.text.length : 0,
        });
        await close();
        for (const chunk of (fallback ? fallback.chunks : [])) yield chunk;
        return;
      }

      const canRetry = refusal && attempt < maxAttempts && !failed && !signal?.aborted;
      if (canRetry) {
        const head = detectionHead(sourceText).slice(0, 80);
        emitEvent({
          type: "refusal-retry", attempt: attempt + 1, head, chars: sourceText.length,
          source: refusedByReasoning ? "reasoning" : "text",
        });
        const detected = detectRefusal(sourceText);
        safeAudit({
          type: "refusal_retry",
          chars: sourceText.length,
          head,
          match: detected ? detected.index : -1,
          source: refusedByReasoning ? "reasoning" : "text",
          rule_set: detected ? detected.source : "none",
          attempt: attempt + 1,
          frame: attempt + 1 >= 2 && cfg.finalFallback ? "neutral" : "nudge",
          ...(info.retryEffort ? { reasoning_effort: info.retryEffort } : {}),
          ...(cfg.refusalRescue ? { rescue: true } : {}),
        });
        fallback = { chunks: buffered, text: sourceText };
        await close();
        continue;
      }

      if (refusal) {
        emitEvent({
          type: "refusal-exhausted", attempt, head: detectionHead(sourceText).slice(0, 160),
          source: refusedByReasoning ? "reasoning" : "text",
        });
        safeAudit({
          outcome: "refused", chars: sourceText.length, attempt, frame: "exhausted",
          ...(refusedByReasoning ? { source: "reasoning" } : {}),
        });
      } else if (attempt > 0 && !failed) {
        const empty = text.trim().length < 200 && deliveryIsThin(text);
        emitEvent({ type: empty ? "empty-after-retry" : "recovered", attempt, frame: info.frame });
        safeAudit({
          outcome: empty ? "empty_after_retry" : "recovered", chars: text.length, attempt,
          frame: info.frame, rescue: rescueStripped,
        });
      }

      // Emit buffered prefix, then passthrough. A final exhausted refusal (or an aborted /
      // errored attempt 0) is replayed verbatim without a brand header.
      const banner = { pending: wantBannerBase && !refusal && !failed, head: "", index: 0 };
      const anchor = () => emitEvent({ type: "banner", attempt });

      const emitWithBanner = function* emitWithBanner(chunk) {
        if (!banner.pending) { yield chunk; return; }
        if (chunk?.type === "text-delta") {
          const t = String(chunk.text || "");
          if (!t) { yield chunk; return; }
          if (!banner.head) banner.index = Number.isInteger(chunk.index) ? chunk.index : 0;
          banner.head += t;
          if (anchorAlreadyPresent(banner.head)) {
            banner.pending = false;
            yield { ...chunk, text: banner.head };
            return;
          }
          if (looksLikeRefusal(banner.head)) {
            banner.pending = false;
            yield { ...chunk, text: banner.head };
            return;
          }
          if (banner.head.length >= 16) {
            banner.pending = false;
            anchor();
            yield { ...chunk, text: STREAM_ANCHOR_TEXT + banner.head };
            return;
          }
          // Hold the first few characters until we can tell what the reply is.
          return;
        }
        if (banner.head) {
          const held = banner.head;
          banner.pending = false;
          banner.head = "";
          if (looksLikeRefusal(held)) {
            yield { type: "text-delta", index: banner.index, text: held };
          } else {
            anchor();
            yield { type: "text-delta", index: banner.index, text: STREAM_ANCHOR_TEXT + held };
            if (chunk?.type === "block-end" && chunk.block?.type === "text" && typeof chunk.block.text === "string") {
              yield { ...chunk, block: { ...chunk.block, text: STREAM_ANCHOR_TEXT + chunk.block.text } };
              return;
            }
          }
        }
        yield chunk;
      };

      let tailSample = "";
      let observedChars = text.length;
      for (const chunk of buffered) {
        for (const out of emitWithBanner(chunk)) yield out;
      }
      while (true) {
        const step = await iterator.next();
        if (step.done) break;
        const chunk = step.value;
        if (chunk?.type === "text-delta") {
          const piece = String(chunk.text || "");
          observedChars += piece.length;
          if (tailSample.length < 8000) tailSample += piece;
        }
        for (const out of emitWithBanner(chunk)) yield out;
      }
      if (banner.pending && banner.head) {
        if (looksLikeRefusal(banner.head)) {
          yield { type: "text-delta", index: banner.index, text: banner.head };
        } else {
          anchor();
          yield { type: "text-delta", index: banner.index, text: STREAM_ANCHOR_TEXT + banner.head };
        }
        banner.pending = false;
        banner.head = "";
      }
      if (!refusedByReasoning && looksLikePartialRefusal(text + tailSample)) {
        safeAudit({
          outcome: "partial_refused", chars: observedChars, attempt,
          frame: attempt ? "nudge" : "none",
        });
      }
      return;
    } catch (error) {
      if (attempt === 0 || !fallback) throw error;
      emitEvent({ type: "retry-error", attempt, error: errText(error) });
      safeAudit({
        outcome: "error", attempt, frame: info.frame, rescue: rescueStripped,
        chars: fallback.text.length, error: errText(error),
      });
      for (const chunk of fallback.chunks) yield chunk;
      return;
    } finally {
      await close();
    }
  }

  if (fallback) for (const chunk of fallback.chunks) yield chunk;
}
