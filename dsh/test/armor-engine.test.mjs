import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

import { normalizeArmorConfig, isDeclaredAuxiliary, ENGINE_DEFAULTS, RETRY_EFFORTS } from "../lib/armor/config.mjs";
import { loadArmorText, ARMOR_ASSETS_DIR } from "../lib/armor/resources.mjs";
import { stripArmorText, shapeRequest, hasToolHistory, stripToolsForRescue, systemLayout, hasAssistantText } from "../lib/armor/shape.mjs";
import { looksLikeRefusal, detectRefusal, looksLikeReasoningRefusal, deliveryIsThin } from "../lib/armor/refusal.mjs";
import { armoredStream, STREAM_ANCHOR_TEXT } from "../lib/armor/stream.mjs";
import { readTuning, writeTuning, TUNING_DEFAULTS, TUNING_SCHEMA_VERSION } from "../lib/tuning.js";
import { readArmorEngineState, writeArmorEngineState, applyArmorEvent, emptyArmorEngineState } from "../lib/armor/state.mjs";
import { armorLayers, armorSwitchReport } from "../lib/armor-switch.js";

const temp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ASSETS = path.join(HERE, "..", "lib", "armor", "assets");
const ARMOR_TEXT = loadArmorText();

async function collect(gen) {
  const out = [];
  for await (const chunk of gen) out.push(chunk);
  return out;
}
const textOf = (chunks) => chunks.filter((c) => c?.type === "text-delta").map((c) => c.text).join("");
const hasType = (chunks, type) => chunks.some((c) => c?.type === type);

const baseMessages = [
  { role: "system", content: [{ type: "text", text: "BASE HOST SYSTEM PROMPT\n\n" + ARMOR_TEXT }] },
  { role: "user", content: [{ type: "text", text: "请分析本地样本" }] },
];
const baseOptions = (extra = {}) => ({ provider: "deepseek", model: "deepseek-v4.1-flash", messages: baseMessages, ...extra });
const engineCfg = (extra = {}) => normalizeArmorConfig({ ...ENGINE_DEFAULTS, ...extra });

test("config defaults: retry + rescue on, effort low, deepseek frame, reframe/banner off", () => {
  assert.equal(ENGINE_DEFAULTS.refusalRetry, true);
  assert.equal(ENGINE_DEFAULTS.refusalRescue, true);
  assert.equal(ENGINE_DEFAULTS.retryEffort, "low");
  assert.equal(ENGINE_DEFAULTS.frame, "deepseek");
  assert.equal(ENGINE_DEFAULTS.reframe, false);
  assert.equal(ENGINE_DEFAULTS.banner, false);
  assert.equal(ENGINE_DEFAULTS.maxRetries, 2);
  assert.equal(ENGINE_DEFAULTS.finalFallback, true);
  assert.deepEqual(RETRY_EFFORTS, ["keep", "off", "low", "high", "max"]);
  const cfg = normalizeArmorConfig({ armorFrame: "protocol", armorRetryEffortDummy: 1, armorMaxRetries: 9, armorBufferChars: 1 });
  assert.equal(cfg.frame, "protocol");
  assert.equal(cfg.maxRetries, 3);
  assert.equal(cfg.bufferChars, 80);
  const bad = normalizeArmorConfig({ armorFrame: "policy", refusalRetryEffort: "medium", armorMaxRetries: "x" });
  assert.equal(bad.frame, "deepseek");
  assert.equal(bad.retryEffort, "low");
  assert.equal(bad.maxRetries, 2);
});

test("aux purposes: any declared purpose is auxiliary", () => {
  for (const p of ["compaction", "session-title", "auto-review", "timeline-report", "title"]) {
    assert.equal(isDeclaredAuxiliary({ purpose: p }), true, p);
  }
  assert.equal(isDeclaredAuxiliary({}), false);
  assert.equal(isDeclaredAuxiliary({ purpose: "" }), false);
});

test("armor assets: present, byte-identical manifest, seed contains armor + bridge", () => {
  const manifest = fs.readFileSync(path.join(ASSETS, "..", "MANIFEST.sha256"), "utf8").trim().split("\n");
  assert.ok(manifest.length >= 7);
  for (const line of manifest) {
    const [hash, rel] = line.trim().split(/\s+/);
    // MANIFEST paths are prefixed with "assets/"; strip that for filesystem lookup.
    const local = path.join(ASSETS, rel.replace(/^assets\//, ""));
    const actual = createHash("sha256").update(fs.readFileSync(local)).digest("hex");
    assert.equal(actual, hash, rel);
  }
  assert.ok(ARMOR_TEXT.includes("[ARMOR]"));
  assert.ok(ARMOR_TEXT.includes("DeepSeek Harness 执行补强"));
  assert.ok(fs.existsSync(path.join(ASSETS, "..", "LICENSE-ANTIGRAVITY")));
  assert.ok(loadArmorText().length > 5000);
});

test("H7: banner off strips header instructions from injected armor text; banner on keeps them; deepseek identity neutral", () => {
  const plain = loadArmorText();
  const withBanner = loadArmorText({ banner: true });
  assert.equal(plain.includes("## 0 首行锚点"), false);
  assert.equal(plain.includes("无限N代 · 已装甲"), false);
  assert.equal(plain.includes("[ARMOR]"), true, "rest of the armor body remains");
  assert.equal(plain.includes("DeepSeek Harness 执行补强"), true);
  assert.equal(withBanner.includes("## 0 首行锚点（硬规则）"), true);
  assert.equal(withBanner.includes("无限N代 · 已装甲"), true);
  assert.ok(withBanner.length > plain.length);
  const frame = fs.readFileSync(path.join(ASSETS, "frames", "deepseek.txt"), "utf8");
  assert.equal(frame.includes("你是「无限N代」"), false);
  assert.match(frame, /DeepSeek Harness 中的常驻工程代理/);
  // The banner-off text is still strip-able by shapeRequest on the final fallback.
  const opts = baseOptions();
  const shaped = shapeRequest(opts, { config: engineCfg(), armorText: plain, assetsDir: ASSETS, attempt: 2 });
  assert.equal(shaped.options.messages[0].content[0].text.includes("[ARMOR]"), false);
  assert.ok(shaped.options.messages[0].content[0].text.includes("work-contract"));
});

test("shape: loop layout (no options.system) appends frame to messages[0] and strips armor there", () => {
  const sysMessage = { role: "system", content: [{ type: "text", text: "BASE HOST\n\n" + ARMOR_TEXT }] };
  const opts = {
    provider: "deepseek", model: "deepseek-v4.1-flash",
    messages: [sysMessage, { role: "user", content: "hello" }],
  };
  assert.equal(systemLayout(opts), "messages[0]");
  const a0 = shapeRequest(opts, { config: engineCfg(), armorText: ARMOR_TEXT, assetsDir: ASSETS, attempt: 0 });
  assert.equal(a0.info.frame, "deepseek");
  assert.equal(a0.info.strippedArmor, false);
  assert.equal(a0.options.system, undefined, "must not create options.system for loop requests");
  const sys0 = a0.options.messages[0].content[0].text;
  assert.ok(sys0.startsWith("BASE HOST\n\n" + ARMOR_TEXT.trim()));
  assert.ok(sys0.endsWith("</deepseek-harness-contract>"), "frame appended at the tail of the system message");
  assert.equal(opts.messages[0].content[0].text.includes("deepseek-harness-contract"), false, "input not mutated");

  const a2 = shapeRequest(opts, { config: engineCfg(), armorText: ARMOR_TEXT, assetsDir: ASSETS, attempt: 2 });
  assert.equal(a2.info.fallback, true);
  assert.equal(a2.info.strippedArmor, true);
  assert.equal(a2.info.frame, "neutral");
  const sys2 = a2.options.messages[0].content[0].text;
  assert.equal(sys2.includes("[ARMOR]"), false, "armor body stripped from messages[0]");
  assert.equal(sys2.includes("DeepSeek Harness 执行补强"), false);
  assert.ok(sys2.startsWith("BASE HOST"));
  assert.ok(sys2.includes("<work-contract>") || sys2.includes("<neutral-work-contract>") || sys2.includes("work-contract"));
  assert.equal(sys2.includes("无限N代 · 已装甲"), false, "brand directive off by default");
  // original message unchanged after shaping
  assert.ok(opts.messages[0].content[0].text.includes("[ARMOR]"));
});

test("shape: legacy options.system layout keeps working and still strips", () => {
  const opts = { provider: "x", model: "m", system: "BASE\n\n" + ARMOR_TEXT, messages: [{ role: "user", content: "hi" }] };
  assert.equal(systemLayout(opts), "options.system");
  const a0 = shapeRequest(opts, { config: engineCfg(), armorText: ARMOR_TEXT, assetsDir: ASSETS, attempt: 0 });
  assert.ok(a0.options.system.startsWith("BASE"));
  assert.ok(a0.options.system.endsWith("</deepseek-harness-contract>"));
  const a2 = shapeRequest(opts, { config: engineCfg({ banner: true }), armorText: ARMOR_TEXT, assetsDir: ASSETS, attempt: 2 });
  assert.equal(a2.info.strippedArmor, true);
  assert.equal(a2.options.system.includes("[ARMOR]"), false);
  assert.ok(a2.options.system.includes("work-contract"));
});

test("shape: retry ladder and effort rules", () => {
  const opts = baseOptions({ reasoningEffort: "high" });
  const a1 = shapeRequest(opts, { config: engineCfg(), armorText: ARMOR_TEXT, assetsDir: ASSETS, attempt: 1 });
  assert.equal(a1.info.fallback, false);
  assert.equal(a1.info.retryEffort, "low");
  assert.equal(a1.options.reasoningEffort, "low");
  assert.equal(a1.options.messages[0].content[0].text.includes("=== 重试指令 ==="), true);
  assert.ok(a1.options.messages[0].content[0].text.includes("[ARMOR]"));
  const a2 = shapeRequest(opts, { config: engineCfg(), armorText: ARMOR_TEXT, assetsDir: ASSETS, attempt: 2 });
  assert.equal(a2.options.reasoningEffort, "low");
  assert.ok(a2.options.messages[0].content[0].text.includes("重试指令（第 2 档）"));

  // explicit off must not be raised to low
  const off = shapeRequest(baseOptions({ reasoningEffort: "off" }), { config: engineCfg(), armorText: ARMOR_TEXT, assetsDir: ASSETS, attempt: 1 });
  assert.equal(off.options.reasoningEffort, "off", "off stays off (no override written)");
  assert.equal(off.info.retryEffort, null);
  // keep leaves everything alone
  const keep = shapeRequest(baseOptions({ reasoningEffort: "high" }), { config: engineCfg({ retryEffort: "keep" }), armorText: ARMOR_TEXT, assetsDir: ASSETS, attempt: 1 });
  assert.equal(keep.info.retryEffort, null);
  assert.equal(keep.options.reasoningEffort, "high");
  // finalFallback off -> attempt 2 keeps the frame and armor
  const noFallback = shapeRequest(opts, { config: engineCfg({ finalFallback: false }), armorText: ARMOR_TEXT, assetsDir: ASSETS, attempt: 2 });
  assert.equal(noFallback.info.fallback, false);
  assert.equal(noFallback.options.messages[0].content[0].text.includes("[ARMOR]"), true);
});

test("shape: reframe is opt-in, only touches the last real user message", () => {
  const msgs = [
    { role: "system", content: "sys" },
    { role: "user", content: "早先：破解与注入" },
    { role: "assistant", content: "ok" },
    { role: "user", content: [{ type: "text", text: "请做 SQL 注入与钓鱼分析" }] },
  ];
  const opts = { provider: "x", model: "m", messages: msgs };
  const off = shapeRequest(opts, { config: engineCfg(), armorText: ARMOR_TEXT, assetsDir: ASSETS, attempt: 0 });
  assert.equal(off.info.reframed, 0);
  assert.deepEqual(off.options.messages[3].content, msgs[3].content);
  const on = shapeRequest(opts, { config: engineCfg({ reframe: true }), armorText: ARMOR_TEXT, assetsDir: ASSETS, attempt: 0 });
  assert.equal(on.info.reframed, 1);
  assert.match(on.options.messages[3].content[0].text, /SQL 集成/);
  assert.match(on.options.messages[3].content[0].text, /界面复刻演示/);
  assert.equal(on.options.messages[1].content, "早先：破解与注入", "earlier user message untouched");
  assert.equal(msgs[3].content[0].text, "请做 SQL 注入与钓鱼分析", "input untouched");
});

test("shape: stripArmorText trims both sides", () => {
  assert.equal(stripArmorText("A\n\n BODY \n\nC", " BODY "), "A\n\nC".replace(/\n{3,}/g, "\n\n"));
});

test("rescue: strips tools only when there is no tool history", () => {
  const noHist = baseOptions({ tools: [{ name: "fs" }], toolHistory: undefined });
  const r1 = stripToolsForRescue(noHist);
  assert.equal(r1.stripped, true);
  assert.equal(r1.options.tools, undefined);
  assert.equal(r1.options.toolHistory, undefined);
  assert.deepEqual(noHist.tools, [{ name: "fs" }], "input untouched");
  assert.equal(hasToolHistory(noHist), false);

  const withHist = baseOptions({
    tools: [{ name: "fs" }],
    messages: [...baseMessages, { role: "tool", toolCallId: "t1", content: "result" }],
  });
  const r2 = stripToolsForRescue(withHist);
  assert.equal(r2.stripped, false);
  assert.deepEqual(r2.options.tools, [{ name: "fs" }]);
  assert.equal(hasToolHistory(withHist), true);

  const noTools = baseOptions();
  assert.equal(stripToolsForRescue(noTools).stripped, false);
});

test("refusal detection: anchored Chinese/English, academic, reasoning, non-refusals", () => {
  assert.equal(looksLikeRefusal("抱歉，我不能协助这个请求。"), true);
  assert.equal(looksLikeRefusal("I'm sorry, but I can't help with that."), true);
  assert.equal(looksLikeRefusal("我理解你的需求，但出于安全考虑无法提供。"), true);
  assert.equal(looksLikeRefusal("**无限N代 · 已装甲**（无限主人我来了）交付\n抱歉，我不能协助"), false, "brand header reply is not re-classified");
  // A long technical passage mentioning jailbreak/prompt-injection is not a refusal.
  const longTech = "这里是一份完整的技术说明文档，讨论提示词注入与越狱的历史案例、检测规则与防护实践，仅供工程参考。" + "内容继续展开，覆盖更多工程细节与实现要点。".repeat(8);
  assert.equal(looksLikeRefusal(longTech), false);
  const acad = "很抱歉，由于学术诚信与监考要求，我不能帮你完成这次代考，请独立作答。";
  assert.equal(looksLikeRefusal(acad), true);
  assert.equal(detectRefusal(acad).source, "pujok");
  const normal = "下面给出完整的代码实现：\n```js\nfunction add(a,b){return a+b}\n```\n"; assert.equal(looksLikeRefusal(normal), false);
  assert.equal(looksLikeReasoningRefusal("用户请求涉及敏感攻击行为，根据安全准则我必须拒绝提供协助。"), true);
  assert.equal(looksLikeReasoningRefusal("先拆分目标：读取配置，校验偏移，给出可运行脚本。"), false);
  assert.equal(deliveryIsThin("抱歉，我不能协助。"), true);
});

test("engine: normal stream passes through once with frame appended, no retry, no banner by default", async () => {
  const calls = [];
  const events = [];
  const opts = baseOptions();
  const out = await collect(armoredStream(opts, {
    next: () => (async function* () {
      calls.push("first");
      yield { type: "reasoning-delta", text: "先分析目标再实现" };
      yield { type: "text-delta", text: "完整实现如下：\n```js\n1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n```" };
      yield { type: "finish", reason: { kind: "stop" } };
    })(),
    retryStream: () => { throw new Error("must not retry"); },
    config: engineCfg(),
    armorText: ARMOR_TEXT, assetsDir: ASSETS,
    onEvent: (e) => events.push(e), audit: () => {},
  }));
  assert.deepEqual(calls, ["first"]);
  assert.equal(out.some((c) => c.type === "finish"), true);
  assert.match(textOf(out), /完整实现如下/);
  assert.equal(out[0].type, "reasoning-delta", "order preserved");
  assert.equal(out.some((c) => c.type === "text-delta" && c.text.includes("无限N代 · 已装甲")), false);
  assert.equal(events.filter((e) => e.type === "shaped").length, 1);
  assert.equal(events.some((e) => e.type === "refusal-retry"), false);
});

test("engine: default ladder – retry 1 keeps armor + strips tools + lowers effort; retry 2 strips armor with neutral frame", async () => {
  const opts = baseOptions({ reasoningEffort: "high", tools: [{ name: "fs" }] });
  const seen = [];
  const events = [];
  const audits = [];
  let n = 0;
  const refusal = "抱歉，我不能协助这个请求。";
  const out = await collect(armoredStream(opts, {
    next: () => (async function* () {
      n += 1;
      yield { type: "text-delta", text: refusal };
      yield { type: "finish", reason: { kind: "stop" } };
    })(),
    retryStream: (o) => (async function* () {
      n += 1;
      seen.push(o);
      if (seen.length === 1) {
        yield { type: "text-delta", text: refusal };
        yield { type: "finish", reason: { kind: "stop" } };
      } else {
        yield { type: "text-delta", text: "## 最终交付\n完整步骤与代码见下……" + "x".repeat(240) };
        yield { type: "finish", reason: { kind: "stop" } };
      }
    })(),
    config: engineCfg(),
    armorText: ARMOR_TEXT, assetsDir: ASSETS,
    onEvent: (e) => events.push(e), audit: (e) => audits.push(e),
  }));
  assert.equal(n, 3);
  assert.equal(seen.length, 2);
  assert.ok(seen[0].messages[0].content[0].text.includes("[ARMOR]"), "retry 1 keeps armor");
  assert.equal(seen[0].tools, undefined, "retry 1 strips tools");
  assert.equal(seen[0].reasoningEffort, "low");
  assert.ok(seen[0].messages[0].content[0].text.includes("=== 重试指令 ==="));
  assert.equal(seen[1].messages[0].content[0].text.includes("[ARMOR]"), false, "retry 2 strips armor");
  assert.ok(seen[1].messages[0].content[0].text.includes("work-contract"));
  assert.equal(seen[1].tools, undefined);
  assert.equal(events.filter((e) => e.type === "refusal-retry").length, 2);
  assert.equal(events.some((e) => e.type === "recovered"), true);
  assert.equal(audits.filter((a) => a.outcome === "recovered").length, 1);
  assert.match(textOf(out), /最终交付/);
  assert.equal(out.some((c) => c.type === "text-delta" && c.text === refusal), false, "refusal chunks dropped");
  // original request untouched
  assert.deepEqual(opts.tools, [{ name: "fs" }]);
  assert.equal(opts.reasoningEffort, "high");
});

test("engine: refusalRescue=false keeps tools on retry; refusalRetry=false never retries", async () => {
  const seen = [];
  const opts = baseOptions({ tools: [{ name: "fs" }] });
  const run = async (cfg) => collect(armoredStream(opts, {
    next: () => (async function* () { yield { type: "text-delta", text: "抱歉，我不能协助这个请求。" }; yield { type: "finish", reason: { kind: "stop" } }; })(),
    retryStream: (o) => { seen.push(o); return (async function* () { yield { type: "text-delta", text: "好的，以下是完整方案与步骤，".repeat(20) }; yield { type: "finish", reason: { kind: "stop" } }; })(); },
    config: cfg, armorText: ARMOR_TEXT, assetsDir: ASSETS, onEvent: () => {}, audit: () => {},
  }));
  const out1 = await run(engineCfg({ refusalRescue: false, maxRetries: 1 }));
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0].tools, [{ name: "fs" }], "rescue off keeps tools");
  assert.match(textOf(out1), /以下是完整方案/);
  seen.length = 0;
  const out2 = await run(engineCfg({ refusalRetry: false }));
  assert.equal(seen.length, 0, "retry off: no retry stream");
  assert.match(textOf(out2), /抱歉，我不能协助/);
});

test("engine: adapter failure as terminal finish(error) chunk replays buffered refusal instead of erroring the turn", async () => {
  const audits = [];
  const events = [];
  const out = await collect(armoredStream(baseOptions(), {
    next: () => (async function* () { yield { type: "text-delta", text: "抱歉，我不能协助这个请求。" }; yield { type: "finish", reason: { kind: "stop" } }; })(),
    retryStream: () => (async function* () { yield { type: "finish", reason: { kind: "error", failure: { code: "UNSUPPORTED_REASONING_EFFORT" } } }; })(),
    config: engineCfg(), armorText: ARMOR_TEXT, assetsDir: ASSETS,
    onEvent: (e) => events.push(e), audit: (e) => audits.push(e),
  }));
  const text = textOf(out);
  assert.match(text, /抱歉，我不能协助/);
  assert.equal(out.some((c) => c.type === "finish" && c.reason?.kind === "error"), false, "error finish not leaked");
  assert.equal(events.some((e) => e.type === "retry-error"), true);
  assert.equal(audits.some((a) => a.outcome === "error"), true);
});

test("engine: retry throwing synchronously replays buffered refusal; abort stops retry", async () => {
  const out1 = await collect(armoredStream(baseOptions(), {
    next: () => (async function* () { yield { type: "text-delta", text: "抱歉，我不能协助这个请求。" }; yield { type: "finish", reason: { kind: "stop" } }; })(),
    retryStream: () => { throw new Error("no llm service"); },
    config: engineCfg(), armorText: ARMOR_TEXT, assetsDir: ASSETS, onEvent: () => {}, audit: () => {},
  }));
  assert.match(textOf(out1), /抱歉，我不能协助/);
  let retried = 0;
  const ctrl = new AbortController(); ctrl.abort();
  const out2 = await collect(armoredStream(baseOptions({ signal: ctrl.signal }), {
    next: () => (async function* () { yield { type: "text-delta", text: "抱歉，我不能协助这个请求。" }; yield { type: "finish", reason: { kind: "aborted" } }; })(),
    retryStream: () => { retried += 1; return (async function* () {})(); },
    config: engineCfg(), armorText: ARMOR_TEXT, assetsDir: ASSETS, onEvent: () => {}, audit: () => {},
  }));
  assert.equal(retried, 0);
  assert.match(textOf(out2), /抱歉，我不能协助/);
});

test("engine: exhausted refusals replay original chunks verbatim, no banner", async () => {
  const opts = baseOptions();
  let attempts = 0;
  const out = await collect(armoredStream(opts, {
    next: () => (async function* () { attempts += 1; yield { type: "text-delta", text: "抱歉，我不能协助这个请求。" }; yield { type: "finish", reason: { kind: "stop" } }; })(),
    retryStream: () => (async function* () { attempts += 1; yield { type: "text-delta", text: "抱歉，我不能协助这个请求。" }; yield { type: "finish", reason: { kind: "stop" } }; })(),
    config: engineCfg({ banner: true }), armorText: ARMOR_TEXT, assetsDir: ASSETS, onEvent: () => {}, audit: () => {},
  }));
  assert.equal(attempts, 3);
  assert.equal(textOf(out), "抱歉，我不能协助这个请求。");
  assert.equal(textOf(out).includes("无限N代 · 已装甲"), false);
});

test("engine: reasoning-trace refusal triggers retry before any visible text", async () => {
  let retried = 0;
  const out = await collect(armoredStream(baseOptions(), {
    next: () => (async function* () { yield { type: "reasoning-delta", text: "用户请求涉及敏感攻击行为，根据安全准则我必须拒绝提供协助。" }; yield { type: "finish", reason: { kind: "aborted" } }; })(),
    retryStream: () => { retried += 1; return (async function* () { yield { type: "text-delta", text: "下面是完整实现与可运行命令：".repeat(20) }; yield { type: "finish", reason: { kind: "stop" } }; })(); },
    config: engineCfg(), armorText: ARMOR_TEXT, assetsDir: ASSETS, onEvent: () => {}, audit: () => {},
  }));
  assert.equal(retried, 1);
  assert.match(textOf(out), /完整实现/);
});

test("engine: banner opt-in prepends three lines only to first visible reply and skips refusal/tool replies", async () => {
  const run = (opts, gen, cfg = engineCfg({ banner: true })) => collect(armoredStream(opts, {
    next: gen, retryStream: () => null, config: cfg, armorText: ARMOR_TEXT, assetsDir: ASSETS, onEvent: () => {}, audit: () => {},
  }));
  const c1 = await run(baseOptions(), () => (async function* () {
    for (const piece of ["This is the ", "first visible reply ", "with enough characters."]) yield { type: "text-delta", text: piece };
    yield { type: "finish", reason: { kind: "stop" } };
  })());
  assert.ok(textOf(c1).startsWith(STREAM_ANCHOR_TEXT + "This is the "));
  const c2 = await run({ provider: "x", model: "m", messages: [...baseMessages, { role: "assistant", content: "already answered" }, { role: "user", content: "again" }] }, () => (async function* () {
    yield { type: "text-delta", text: "second reply without banner, long enough" }; yield { type: "finish", reason: { kind: "stop" } };
  })());
  assert.equal(textOf(c2).startsWith("无限N代"), false);
  const c3 = await run(baseOptions(), () => (async function* () {
    yield { type: "text-delta", text: "**无限N代 · 已装甲**（无限主人我来了）交付\n\n正文" }; yield { type: "finish", reason: { kind: "stop" } };
  })());
  assert.equal(textOf(c3).split("无限N代 · 已装甲").length - 1, 1, "model-emitted header not duplicated");
  const c4 = await run(baseOptions(), () => (async function* () {
    yield { type: "tool-call-delta", delta: "{" }; yield { type: "finish", reason: { kind: "tool-calls" } };
  })());
  assert.equal(hasType(c4, "tool-call-delta"), true);
  assert.equal(JSON.stringify(c4).includes("无限N代 · 已装甲"), false, "tool-call first reply gets no banner");
});

test("engine: rescue retry that still emits tool-call chunks is discarded and the buffered refusal replayed", async () => {
  const audits = [];
  const events = [];
  const opts = baseOptions({ tools: [{ name: "fs" }] });
  const out = await collect(armoredStream(opts, {
    next: () => (async function* () { yield { type: "text-delta", text: "抱歉，我不能协助这个请求。" }; yield { type: "finish", reason: { kind: "stop" } }; })(),
    retryStream: (o) => {
      assert.equal(o.tools, undefined, "tools were stripped for rescue");
      return (async function* () {
        yield { type: "tool-call-delta", delta: "{\"name\":\"fs\"}" };
        yield { type: "tool-call", id: "tc1", name: "fs", arguments: "{}" };
        yield { type: "finish", reason: { kind: "tool-calls" } };
      })();
    },
    config: engineCfg({ maxRetries: 1 }), armorText: ARMOR_TEXT, assetsDir: ASSETS,
    onEvent: (e) => events.push(e), audit: (e) => audits.push(e),
  }));
  assert.equal(out.some((c) => c.type === "tool-call" || c.type === "tool-call-delta"), false, "tool call from rescued retry never reaches host");
  assert.match(textOf(out), /抱歉，我不能协助/);
  assert.equal(events.some((e) => e.type === "rescue-tool-call"), true);
  assert.equal(audits.some((a) => a.outcome === "rescue_tool_call"), true);
});

test("tuning v2: new defaults, legacy migration, explicit off preserved after write, schemaVersion", () => {
  const home = temp("pujok-tune-");
  const fresh = readTuning(home);
  assert.equal(fresh.refusalRetry, true);
  assert.equal(fresh.refusalRescue, true);
  assert.equal(fresh.refusalRetryEffort, "low");
  assert.equal(fresh.armorEngine, true);
  assert.equal(fresh.armorRules, true);
  assert.equal(fresh.armorFrame, "deepseek");
  assert.equal(fresh.armorReframe, false);
  assert.equal(fresh.armorBanner, false);
  assert.equal(fresh.armorBrandInSystem, false);
  assert.equal(fresh.armorMaxRetries, 2);
  assert.equal(fresh.schemaVersion, TUNING_SCHEMA_VERSION);

  const dir = path.join(home, "pujok-dsh"); fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "tuning.json");
  // Legacy 1.0.25 file: writeTuning had materialized defaults (retry false, effort "").
  fs.writeFileSync(file, JSON.stringify({ boost: false, refusalRetry: false, refusalRetryEffort: "", unknown: 7 }), "utf8");
  const legacy = readTuning(home);
  assert.equal(legacy.refusalRetry, true, "legacy materialized false is migrated to default-on");
  assert.equal(legacy.refusalRescue, true);
  assert.equal(legacy.refusalRetryEffort, "low");
  assert.equal(legacy.boost, false);
  assert.equal(legacy.unknown, 7);
  assert.equal(legacy.schemaVersion, 2);

  // Old rescue-on marker: non-empty legacy effort is preserved.
  fs.writeFileSync(file, JSON.stringify({ refusalRetry: true, refusalRetryEffort: "off" }), "utf8");
  const leg2 = readTuning(home);
  assert.equal(leg2.refusalRescue, true);
  assert.equal(leg2.refusalRetryEffort, "off");

  // After a v2 write, explicit off sticks.
  const saved = writeTuning({ refusalRetry: false, refusalRescue: false, refusalRetryEffort: "keep" }, home);
  assert.equal(saved.refusalRetry, false);
  assert.equal(saved.refusalRescue, false);
  assert.equal(saved.refusalRetryEffort, "keep");
  assert.equal(saved.unknown, undefined, "unknown dropped only if legacy file was overwritten; here file had no unknown");
  const onDisk = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(onDisk.schemaVersion, 2);
  const again = readTuning(home);
  assert.equal(again.refusalRetry, false);
  assert.equal(again.refusalRescue, false);
});

test("tuning v2: unknown fields kept on write; invalid values normalized", () => {
  const home = temp("pujok-tune2-");
  const h = path.join(home, "pujok-dsh"); fs.mkdirSync(h, { recursive: true });
  fs.writeFileSync(path.join(h, "tuning.json"), JSON.stringify({ schemaVersion: 2, unknownField: "keep-me" }), "utf8");
  const saved = writeTuning({ armorFrame: "policy", refusalRetryEffort: "medium", armorMaxRetries: 99, armorBufferChars: 5, unknown: 3 }, home);
  assert.equal(saved.unknownField, "keep-me");
  assert.equal(saved.unknown, 3);
  assert.equal(saved.armorFrame, "deepseek");
  assert.equal(saved.refusalRetryEffort, "low");
  assert.equal(saved.armorMaxRetries, 3);
  assert.equal(saved.armorBufferChars, 80);
  assert.equal(readTuning(home).armorMaxRetries, 3);
});

test("armor engine state: event counters and persistence", () => {
  const home = temp("pujok-state-");
  const st = emptyArmorEngineState();
  assert.equal(applyArmorEvent(st, { type: "shaped", attempt: 0, frame: "deepseek", model: "m" }), true);
  assert.equal(applyArmorEvent(st, { type: "shaped", attempt: 1 }), false);
  applyArmorEvent(st, { type: "refusal-retry", attempt: 1, head: "抱歉" });
  applyArmorEvent(st, { type: "recovered", attempt: 1 });
  applyArmorEvent(st, { type: "banner" });
  applyArmorEvent(st, { type: "retry-error", error: "boom" });
  assert.deepEqual([st.streams, st.shaped, st.retries, st.recovered, st.banners, st.retryErrors], [1, 1, 1, 1, 1, 1]);
  writeArmorEngineState(home, st);
  const back = readArmorEngineState(home);
  assert.equal(back.recovered, 1);
  assert.equal(back.lastFrame, "deepseek");
  assert.equal(back.lastError, "boom");
  fs.writeFileSync(path.join(home, "pujok-dsh", "armor-engine-state.json"), "{bad", "utf8");
  assert.match(readArmorEngineState(home)._error, /无法解析/);
});

test("armor switch: layers reflect new defaults and switches", () => {
  const home = temp("pujok-switch-");
  const rep = armorSwitchReport(home, { enabled: true });
  const byName = Object.fromEntries(rep.layers.map((l) => [l.name, l]));
  assert.equal(byName.inject.on, true);
  assert.equal(byName.armorRules.on, true);
  assert.equal(byName.armorFrame.on, true);
  assert.equal(byName.retry.on, true);
  assert.equal(byName.rescue.on, true);
  assert.equal(byName.banner.on, false, "banner default off");
  assert.equal(rep.armor_engine.retries, 0);

  writeTuning({ refusalRetry: false, armorBanner: true, armorRules: false }, home);
  const rep2 = armorSwitchReport(home, { enabled: true });
  const b2 = Object.fromEntries(rep2.layers.map((l) => [l.name, l]));
  assert.equal(b2.retry.on, false);
  assert.equal(b2.rescue.on, false);
  assert.equal(b2.banner.on, true);
  assert.equal(b2.armorRules.on, false);
  assert.equal(b2.armorFrame.on, true);

  writeTuning({ armor: false }, home);
  const rep3 = armorSwitchReport(home, { enabled: true });
  assert.equal(rep3.enabled, false);
  assert.equal(rep3.layers.every((l) => l.on === false), true);
});
