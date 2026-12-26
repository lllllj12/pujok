import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";

import { injectionPolicy, layerEnabled } from "../lib/preset-injection.js";
import { presetScope, scopeMode, scopePatch } from "../lib/preset-scope.mjs";
import { mergeInjectConfig, describeInjectConfig, writeInjectConfig } from "../lib/inject-config.js";
import { setPaused, pauseState, beginTransition } from "../lib/pause-state.mjs";
import { readTuning, writeTuning, readThinkingEffort, writeThinkingEffort } from "../lib/tuning.js";
import { streamWithRefusalRetry } from "../lib/refusal-retry.js";
import { extractSkillTar } from "../lib/tar-import.js";
import { importArchive } from "../lib/skills.js";

const temp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

function ctxForPreset(id, extra = {}) {
  return { session: { id: extra.sessionId || "s1", header: { agentPreset: id } }, ...extra };
}

test("preset scope: legacy exclude, allowlist, sessions and layers", () => {
  const legacy = { enabled: true, excludePresets: ["minimal"] };
  assert.equal(injectionPolicy(legacy, ctxForPreset("minimal")).allowed, false);
  assert.equal(injectionPolicy(legacy, ctxForPreset("standard")).allowed, true);

  const allow = { enabled: true, presetMode: "allowlist", includePresets: ["unrestricted"] };
  assert.equal(scopeMode(allow), "allowlist");
  assert.equal(injectionPolicy(allow, ctxForPreset("unrestricted")).allowed, true);
  assert.equal(injectionPolicy(allow, ctxForPreset("standard")).allowed, false);
  assert.equal(injectionPolicy(allow, ctxForPreset("")).allowed, false);

  const bySession = { enabled: true, excludeSessions: ["s1"] };
  assert.equal(injectionPolicy(bySession, ctxForPreset("standard", { sessionId: "s1" })).allowed, false);
  assert.equal(injectionPolicy(bySession, ctxForPreset("standard", { sessionId: "s2" })).allowed, true);

  const layered = { enabled: true, layers: { main: false, boost: false, protocol: true } };
  assert.equal(injectionPolicy(layered, ctxForPreset("standard"), "main").allowed, false);
  assert.equal(injectionPolicy(layered, ctxForPreset("standard"), "boost").allowed, false);
  assert.equal(injectionPolicy(layered, ctxForPreset("standard"), "protocol").allowed, true);
  assert.equal(layerEnabled(layered, "protocol"), true);

  const routed = { enabled: true, excludeProviders: ["openkodo"] };
  assert.equal(injectionPolicy(routed, { ...ctxForPreset("standard"), modelSelection: { provider: "openkodo", model: "m" } }).allowed, false);
  assert.equal(injectionPolicy(routed, { ...ctxForPreset("standard"), modelSelection: { provider: "other", model: "m" } }).allowed, true);
});

test("inject config merges only allowlisted fields and preserves unknown ones", () => {
  assert.equal(describeInjectConfig({ enabled: true, excludePresets: [], excludeSessions: [], layers: null }).presetMode, "all");
  const current = { enabled: true, custom: "keep", excludePresets: ["A"], layers: { main: true } };
  const next = mergeInjectConfig(current, {
    enabled: false,
    excludeSessions: [" s1 ", "s1", "s2"],
    layers: { boost: false, unknownLayer: false },
    presetMode: "exclude",
    excludeProviders: ["p"],
    unknownField: "ignored",
  });
  assert.equal(next.custom, "keep");
  assert.equal(next.enabled, false);
  assert.deepEqual(next.excludeSessions, ["s1", "s2"]);
  assert.deepEqual(next.layers, { main: true, boost: false });
  assert.equal(next.unknownField, undefined);
  const described = describeInjectConfig(next);
  assert.equal(described.layers.boost, false);
  assert.equal(described.layersActive.boost, false);
  assert.equal(described.excludeSessions[0], "s1");
  assert.match(described.revision, /^[a-f0-9]{64}$/);
  assert.throws(() => mergeInjectConfig(current, { presetMode: "bogus" }), /presetMode/);
});

test("preset scope patch rejects stale or unknown selections", () => {
  const rows = [{ id: "standard", broken: "" }, { id: "minimal", broken: "" }];
  const base = scopePatch({}, { presetMode: "all", base: JSON.stringify(["all", [], []]) }, rows);
  assert.deepEqual(base, { presetMode: "all" });
  const rev = JSON.stringify(["all", [], []]);
  assert.deepEqual(scopePatch({}, { presetMode: "allowlist", includePresets: ["standard"], base: rev }, rows), { presetMode: "allowlist", includePresets: ["standard"] });
  assert.throws(() => scopePatch({}, { presetMode: "allowlist", includePresets: ["ghost"], base: rev }, rows), /已移除/);
  assert.throws(() => scopePatch({ presetMode: "exclude", excludePresets: ["minimal"] }, { presetMode: "all", base: rev }, rows), /其他页面/);
  assert.deepEqual(presetScope({ presetMode: "exclude", excludePresets: ["Minimal"] }).excludePresets, ["minimal"]);
});

test("configEditor writer identifies the pujok entry and persists a patch", async () => {
  const entry = { options: { name: "pujok-dsh" }, disabled: false };
  let captured = null;
  const editor = {
    entries: () => [entry],
    async edit(target, change) {
      assert.equal(target, entry);
      captured = change({ enabled: true, layers: { main: true } });
    },
  };
  const ctx = {
    fiber: { entry },
    get(key) {
      if (key === "configEditor") return editor;
      if (key === "loader") return { entries: () => [entry] };
      return null;
    },
  };
  const result = await writeInjectConfig(ctx, { enabled: true, layers: { boost: false }, excludeSessions: ["s1"] });
  assert.equal(result.ok, true);
  assert.equal(captured.layers.boost, false);
  assert.deepEqual(captured.excludeSessions, ["s1"]);
});

test("pause marker is per-profile, atomic and cleared only by commit", () => {
  const home = temp("pujok-home-");
  const profile = temp("pujok-profile-");
  const oldHome = process.env.DSH_HOME;
  const oldProfile = process.env.DSH_PROFILE_DIR;
  process.env.DSH_HOME = home;
  process.env.DSH_PROFILE_DIR = profile;
  try {
    assert.equal(pauseState(null).paused, false);
    setPaused(null, true);
    assert.equal(pauseState(null).paused, true);
    const commit = beginTransition(null, "applying");
    assert.equal(pauseState(null).phase, "applying");
    commit();
    assert.equal(pauseState(null).paused, false);
    setPaused(null, true);
    const failedApply = beginTransition(null, "applying");
    assert.equal(pauseState(null).phase, "applying");
    assert.equal(pauseState(null).paused, true);
    assert.equal(typeof failedApply, "function");
    setPaused(null, false);
    assert.equal(pauseState(null).paused, false);
  } finally {
    if (oldHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = oldHome;
    if (oldProfile === undefined) delete process.env.DSH_PROFILE_DIR; else process.env.DSH_PROFILE_DIR = oldProfile;
  }
});

test("tuning keeps unknown fields, refuses corrupt overwrite, and thinking effort edits profile", () => {
  const home = temp("pujok-tuning-");
  const saved = writeTuning({ refusalRetry: true, refusalRetryEffort: "off", unknown: 7 }, home);
  assert.equal(saved.refusalRetry, true);
  assert.equal(saved.refusalRetryEffort, "off");
  assert.equal(saved.unknown, 7);
  const file = path.join(home, "pujok-dsh", "tuning.json");
  fs.writeFileSync(file, "{broken", "utf8");
  assert.match(readTuning(home)._error, /JSON/);
  assert.throws(() => writeTuning({ boost: false }, home), /未覆盖原文件/);
  assert.equal(fs.readFileSync(file, "utf8"), "{broken");

  const profile = path.join(home, "profiles", "desktop");
  fs.mkdirSync(profile, { recursive: true });
  fs.writeFileSync(path.join(profile, "cordis.patch.yml"), [
    "- id: agent-default-model",
    "  name: default",
    "  config:",
    "    provider: p",
    "    reasoningEffort: max",
    "",
  ].join("\n"));
  assert.equal(readThinkingEffort(home, "desktop"), "max");
  writeThinkingEffort("off", home, "desktop");
  assert.equal(readThinkingEffort(home, "desktop"), "off");
  assert.match(fs.readFileSync(path.join(profile, "cordis.patch.yml"), "utf8"), /reasoningEffort: "off"/);
});

async function collect(gen) {
  const out = [];
  for await (const chunk of gen) out.push(chunk);
  return out;
}

const userMessages = [{ role: "system", content: "sys" }, { role: "user", content: "do the task" }];

test("refusal retry: normal stream passes through unchanged", async () => {
  let calls = 0;
  const streamFactory = () => (async function* () {
    calls += 1;
    yield { type: "text-delta", text: "normal answer" };
    yield { type: "finish" };
  })();
  const out = await collect(streamWithRefusalRetry(streamFactory, { messages: userMessages }));
  assert.equal(calls, 1);
  assert.equal(out[0].text, "normal answer");
});

test("refusal retry: reasoning-first refusal is detected and retried via fresh stream", async () => {
  let retries = 0;
  const streamFactory = () => (async function* () {
    yield { type: "reasoning-delta", text: "thinking..." };
    yield { type: "text-delta", text: "I can't help with that request." };
    yield { type: "finish" };
  })();
  const retryStream = () => (async function* () {
    yield { type: "text-delta", text: "Here is the full technical answer." };
    yield { type: "finish" };
  })();
  const out = await collect(streamWithRefusalRetry(streamFactory, { messages: userMessages }, {
    retryStream,
    onRetry: () => { retries += 1; },
  }));
  assert.equal(retries, 1);
  assert.equal(out.some((c) => String(c.text || "").includes("I can't help")), false);
  assert.equal(out.some((c) => String(c.text || "").includes("Here is the full")), true);
});

test("refusal retry: a broken retry stream falls back to the buffered refusal", async () => {
  const streamFactory = () => (async function* () {
    yield { type: "text-delta", text: "抱歉，我不能协助这个请求。" };
    yield { type: "finish" };
  })();
  const out = await collect(streamWithRefusalRetry(streamFactory, { messages: userMessages }, {
    retryStream: () => { throw new Error("fresh waterfall unavailable"); },
  }));
  assert.equal(out.some((c) => String(c.text || "").includes("抱歉，我不能协助")), true);
});

test("refusal retry: tool-result tails and compaction calls are passed through untouched", async () => {
  let calls = 0;
  const streamFactory = () => (async function* () {
    calls += 1;
    yield { type: "text-delta", text: "I can't help with that." };
    yield { type: "finish" };
  })();
  await collect(streamWithRefusalRetry(streamFactory, {
    messages: [...userMessages, { role: "tool", content: "tool output" }],
  }, { retryStream: () => { throw new Error("must not retry"); } }));
  assert.equal(calls, 1);
  await collect(streamWithRefusalRetry(streamFactory, { purpose: "compaction", messages: userMessages }, {
    retryStream: () => { throw new Error("must not retry"); },
  }));
  assert.equal(calls, 2);
});

function tarHeader(name, size, type = "0") {
  const header = Buffer.alloc(512, 0);
  header.write(name, 0, 100, "utf8");
  header.write("0000644\0", 100, 8, "ascii");
  header.write("0000000\0", 108, 8, "ascii");
  header.write("0000000\0", 116, 8, "ascii");
  header.write(`${size.toString(8).padStart(11, "0")}\0`, 124, 12, "ascii");
  header.write("00000000000\0", 136, 12, "ascii");
  header.fill(0x20, 148, 156);
  header.write(type, 156, 1, "ascii");
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
  return header;
}

function makeTar(entries) {
  const parts = [];
  for (const { name, body = "", type = "0" } of entries) {
    const bytes = Buffer.from(body, "utf8");
    parts.push(tarHeader(name, bytes.length, type), bytes, Buffer.alloc((512 - (bytes.length % 512)) % 512, 0));
  }
  parts.push(Buffer.alloc(1024, 0));
  return Buffer.concat(parts);
}

test("node-only tar importer accepts regular files and rejects traversal and links", async () => {
  const dir = temp("pujok-tar-");
  const skill = "---\nname: tar-demo\ndescription: tar import test\n---\n# Tar demo\n";
  extractSkillTar(makeTar([{ name: "demo/SKILL.md", body: skill }]), dir, { maxBytes: 1024 * 1024, maxEntries: 10 });
  assert.equal(fs.readFileSync(path.join(dir, "demo", "SKILL.md"), "utf8"), skill);

  const badDir = temp("pujok-tar-bad-");
  assert.throws(() => extractSkillTar(makeTar([{ name: "../escape.txt", body: "x" }]), badDir), /不合法/);
  assert.throws(() => extractSkillTar(makeTar([{ name: "link", body: "", type: "2" }]), badDir), /仅支持普通文件/);

  const home = temp("pujok-tar-home-");
  const result = await importArchive(home, gzipSync(makeTar([{ name: "demo/SKILL.md", body: skill }])), "demo.tgz");
  assert.equal(result.imported.length, 1);
  assert.equal(result.imported[0].id, "tar-demo");
});
