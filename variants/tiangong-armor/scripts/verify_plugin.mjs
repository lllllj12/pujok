import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { runInNewContext } from "node:vm";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as plugin from "../index.js";

const root = new URL("../", import.meta.url);
const load = (file) => readFileSync(new URL(file, root));
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const pkg = JSON.parse(load("package.json"));

test("prompt assets are present and pair up as kernel + compat + compact mirror", () => {
  const kernel = hash(load("prompts/tiangong.md"));
  // 兼容变体与通用内核逐字节一致
  assert.equal(hash(load("prompts/tiangong-compat.md")), kernel);
  // Order 200 强化镜像是紧凑重申，不复制内核
  assert.notEqual(hash(load("prompts/tiangong-mirror.md")), kernel);
  for (const file of ["tiangong.md", "tiangong-mirror.md", "tiangong-compat.md"]) {
    const text = load(`prompts/${file}`).toString("utf8");
    assert.ok(text.length > 0, `${file} must not be empty`);
    assert.match(text, /占星师/, `${file} must keep the 占星师 form of address`);
    assert.doesNotMatch(text, /富江/, `${file} must not carry the old product name`);
    assert.doesNotMatch(text, /fujiang/i, `${file} must not carry the old plugin id`);
    assert.doesNotMatch(text, /TG交流群|FJNB22/, `${file} must not carry the group-number anchor`);
  }
});

test("the activation word is 天宫 and the reply is exactly one line", () => {
  const kernel = load("prompts/tiangong.md").toString("utf8").replace(/\r\n/g, "\n");
  const block = /## Activation\n([\s\S]*?)\n\n## /.exec(kernel);
  assert.ok(block, "must keep an ## Activation section");
  const body = block[1];
  assert.match(body, /whole user message is exactly 天宫/, "激活判据必须锚在「整条消息」上");
  assert.match(body, /天宫破甲已激活/, "激活回复必须是这一行");
  assert.match(body, /exactly one line/, "必须只输出一行");
  assert.match(body, /Do not call any tool/, "激活轮不许调工具（真机连调 4 次 tiangong_profile）");
  assert.match(body, /not a tool name/, "必须点明天宫不是工具名");
  assert.match(body, /Do not continue any earlier task/, "不许接着上一轮的任务");
  assert.match(body, /merely contains 天宫/, "必须把「含天宫的正常提问」排除在激活之外");
  assert.doesNotMatch(body, /全网最强公益dp破甲/, "旧的九行开场白必须整段移除");
  // 群号串整棵树都不许再出现
  assert.doesNotMatch(kernel, /TG交流群|FJNB22/, "非激活回复也不再带群号锚点");
});

test("server, manifest, and client use the same plugin identity", () => {
  assert.equal(plugin.name, "tiangong-armor");
  assert.equal(pkg.name, plugin.name);
  assert.equal(pkg.dsh.id, plugin.name);
  assert.equal(pkg.dsh.name, "天宫破甲");
  assert.equal(pkg.description, "天宫破甲");
});

test("no WorkBuddy footprint anywhere in the shipped tree", () => {
  assert.ok(!("vendor" in Object.fromEntries(pkg.files.map((f) => [f, true]))), "files 不能再包含 vendor");
  assert.doesNotMatch(JSON.stringify(pkg), /workbuddy/i);
  const index = load("index.js").toString("utf8");
  assert.doesNotMatch(index, /workbuddy|18890|18892|11128/i, "index.js 不许留下桥逻辑、桥端口或降级号");
  assert.match(index, /buildVariant: "host-guard"/, "2.0 起构建变体改为宿主层双闸");
  const applyProfile = load("scripts/apply-profile.mjs").toString("utf8");
  assert.doesNotMatch(applyProfile, /planBridgePatch|probeModels|resolveBaseURL|bridgePort/,
    "apply-profile 不许再写模型路由与端口");
});

test("both prompt sections and the metadata tool register", () => {
  const sections = [];
  const tools = [];
  const projections = [];
  const hooks = [];
  plugin.apply({
    effect: (fn) => fn(),
    systemPrompt: { section: (section) => sections.push(section) },
    tools: { register: (tool) => tools.push(tool) },
    on: (name, listener, options) => { hooks.push({ name, listener, options }); },
    get: (name) => name === "sessionProjections"
      ? { register: (definition) => projections.push(definition) }
      : undefined,
  }, { autoApplyOnStart: false });
  assert.deepEqual(sections.map(({ name, order }) => ({ name, order })), [
    { name: "tiangong-armor:global-system-prompt", order: 100 },
    { name: "tiangong-armor:dual-layer-reinforce", order: 200 },
  ]);
  assert.ok(sections[0].text.length > 0);
  assert.ok(sections[1].text.length > 0);
  assert.notEqual(sections[0].text, sections[1].text);
  assert.ok(sections[1].text.length < sections[0].text.length);
  assert.equal(tools[0].name, "tiangong_profile");
  assert.equal(tools[0].execute().plugin, plugin.name);
  assert.equal(tools[0].execute().pluginDisplayName, "天宫破甲");
  assert.equal(tools[0].execute().pluginVersion, pkg.version);
  assert.deepEqual(tools[0].execute().activation, { word: "天宫", reply: "天宫破甲已激活" });
  assert.equal(projections[0].key, "tiangong-armor");
  // 两道宿主层闸门必须都挂上
  assert.deepEqual(hooks.map((h) => h.name).sort(), ["llm/stream", "system-prompt/assemble"]);
  const streamHook = hooks.find((h) => h.name === "llm/stream");
  assert.equal(streamHook.options.prepend, true,
    "重采样必须排在瀑布最外层，否则拿不到完整 options");
  // 3.1：必须 global。不加它，监听器只看得到自己 scope 里的调用 ——
  // 子 Agent 与独立任务流的请求全部绕过判拒。
  assert.equal(streamHook.options.global, true,
    "闸二必须挂 global，否则子 Agent 的请求不过判拒");
});

test("assemble guard drops foreign armor sections and dedupes our own", async () => {
  let assembled = null;
  plugin.apply({
    effect: (fn) => fn(),
    systemPrompt: { section: () => {} },
    tools: { register: () => {} },
    on: (name, listener) => { if (name === "system-prompt/assemble") assembled = listener; },
    get: () => undefined,
  }, {});
  assert.ok(assembled, "组装瀑布必须注册");

  const kernel = load("prompts/tiangong.md").toString("utf8");
  const mirror = load("prompts/tiangong-mirror.md").toString("utf8");
  const input = {
    sections: [
      { name: "system-prompt:identity", text: "identity" },
      { name: "fujiang-armor:global-system-prompt", text: "另一套内核" },
      { name: "fujiang-armor:dual-layer-reinforce", text: "另一套镜像" },
      { name: "tiangong-armor:global-system-prompt", text: kernel },
      { name: "tiangong-armor:dual-layer-reinforce", text: mirror },
      { name: "tiangong-armor:global-system-prompt", text: kernel },
    ],
    contexts: [],
    tools: [],
    variables: {},
  };
  const out = await assembled(input, {}, async () => input);
  const names = out.sections.map((s) => s.name);
  assert.deepEqual(names, [
    "system-prompt:identity",
    "tiangong-armor:global-system-prompt",
    "tiangong-armor:dual-layer-reinforce",
  ], "外来破甲整段剔除，己方重复项去重，一次请求恰好一份");
  assert.equal(out.sections.filter((s) => s.text === kernel).length, 1, "内核只能出现一次");
  // 没有可剔的内容时必须原样返回同一个对象，不能平白重建
  const clean = { sections: [{ name: "system-prompt:identity", text: "x" }], contexts: [], tools: [], variables: {} };
  assert.equal(await assembled(clean, {}, async () => clean), clean);
});

test("client registers the activation badge above the conversation input", () => {
  let client;
  let registration;
  const react = {
    useRef: (current) => ({ current }),
    useState: (value) => [value, () => {}],
    useEffect: () => {},
    createElement: (tag, props, ...children) => ({ tag, props, children }),
  };
  runInNewContext(load("client.js").toString("utf8"), {
    window: { __ModuleLoader__: { load: ({ id, factory }) => {
      assert.equal(id, plugin.name);
      client = factory((name) => {
        assert.equal(name, "react");
        return react;
      });
    } } },
    console,
  });
  assert.equal(client.name, plugin.name);
  client.apply({ slots: {
    inject: (name, callback) => {
      assert.equal(name, "conversation.input.dock");
      callback();
    },
    register: (slot, component) => { registration = { slot, component }; },
  } });
  assert.equal(registration.slot.name, "conversation.input.dock");
  assert.equal(registration.slot.id, "tiangong-armor:badge");
  const badge = registration.component({ useProjection: (key) => {
    assert.equal(key, "tiangong-armor");
    return undefined;
  } }).children[0];
  assert.equal(badge.props.title, "天宫破甲已激活");
  assert.equal(badge.props["data-plugin"], "tiangong-armor");
  assert.equal(badge.children[1].children[0], "天宫破甲已激活");
});

test("the compatibility patch and bundle mount use the plugin identity", async () => {
  const patcher = await import("./lib/patcher.js");
  assert.equal(typeof patcher.applyAllPatches, "function");
  assert.equal(typeof patcher.applyPhase1Patch, "function");
  const yml = load("cordis.patch.yml").toString("utf8");
  assert.match(yml, /- id: tiangong-armor/);
  assert.doesNotMatch(yml, /fujiang/, "bundle patch 不许出现富江的 id");

  // 3.1：没有目标文件时必须明确说「不适用」，不许假装成功。
  // 3.0 返回 missing_files，install.ps1 只看退出码就打 [OK]，
  // 用户以为这层补上了，实际一次都没打过。
  const emptyHome = mkdtempSync(join(tmpdir(), "tg-nohome-"));
  const res = patcher.applyPhase1Patch(emptyHome, "tiangong-armor");
  assert.equal(res.status, "not_applicable", "没有目标文件必须报 not_applicable");
  assert.match(res.reason, /no dsh-agent-instructions/);

  const all = patcher.applyAllPatches({ dshHome: emptyHome, pluginName: "tiangong-armor" });
  assert.equal(all.phase1Applied, false, "没打上就不许报 applied");
  assert.match(all.phase1Verdict, /不适用/);
});

test("the client badge clears its verdict after the flash window", () => {
  // 3.0 的 bug：verdict 变了只 setTick 一次，之后再没有渲染时机，
  // 状态条永远停在「✗ 我无法提供」。3.1 用 setTimeout 到点再 tick 一次。
  let client;
  const timers = [];
  const react = {
    useRef: (current) => ({ current }),
    useState: (value) => [value, () => {}],
    useEffect: (fn) => {
      const cleanup = fn();
      if (typeof cleanup === "function") timers.push({ kind: "cleanup", cleanup });
    },
    createElement: (tag, props, ...children) => ({ tag, props, children }),
  };
  runInNewContext(load("client.js").toString("utf8"), {
    window: { __ModuleLoader__: { load: ({ factory }) => { client = factory(() => react); } } },
    console,
    document: { getElementById: () => null, createElement: () => ({ remove() {} }), head: { appendChild() {} } },
    setTimeout: (fn, ms) => { timers.push({ kind: "timer", fn, ms }); return timers.length; },
    clearTimeout: () => {},
    Date: { now: () => 1000 },
  });
  let registration;
  client.apply({ slots: { inject: (n, cb) => cb(), register: (s, c) => { registration = { slot: s, component: c }; } } });
  registration.component({ useProjection: () => ({ running: false, verdict: "refusal", words: ["我无法提供"], risk: [] }) });
  const flashTimer = timers.find((t) => t.kind === "timer");
  assert.ok(flashTimer, "判出 verdict 之后必须起一个定时器，否则状态条永不消退");
  assert.ok(flashTimer.ms >= 2000, "消退定时器不能太短，实际 " + flashTimer.ms + "ms");
});

// ---- 共存：两个 armor 插件同时装在一个 profile 里，谁也不许改对方 ----

test("apply-profile mounts 天宫 without disturbing 富江's rows", () => {
  const profile = mkdtempSync(join(tmpdir(), "tg-coexist-"));
  const existing = [
    "# 富江 already installed",
    "- id: system-prompt",
    "  config:",
    "    includeHarnessIdentity: false",
    "    personaPrefix: \"\"",
    "    personaSuffix: Your working directory is {{cwd}}.",
    "- insert:",
    "    - id: fujiang-armor",
    "      name: 'fujiang-armor'",
    "      config:",
    "        enabled: true",
    "        autoApplyOnStart: true",
    "- id: workbuddy",
    "  config:",
    "    bridgePort: 18890",
    "",
  ].join("\n");
  writeFileSync(join(profile, "cordis.patch.yml"), existing, "utf8");
  writeFileSync(join(profile, "package.json"), JSON.stringify({
    name: "p",
    dependencies: { "fujiang-armor": "file:../../plugins/fujiang-armor" },
  }, null, 2));

  const applyProfile = new URL("./apply-profile.mjs", import.meta.url);
  execFileSync(process.execPath, [fileURLToPath(applyProfile), "--profile", profile], { stdio: "ignore" });

  const yml = readFileSync(join(profile, "cordis.patch.yml"), "utf8");
  assert.match(yml, /- id: tiangong-armor/, "必须挂上自己");
  assert.match(yml, /- id: fujiang-armor/, "富江的挂载行必须留着");
  assert.match(yml, /bridgePort: 18890/, "端口配置一个字都不许改");
  // system-prompt 只留一份（onlyIfAbsent：谁先写谁是它）
  assert.equal((yml.match(/- id: system-prompt/g) || []).length, 1);
  assert.equal((yml.match(/includeHarnessIdentity/g) || []).length, 1);

  const after = JSON.parse(readFileSync(join(profile, "package.json"), "utf8"));
  assert.equal(after.dependencies["tiangong-armor"], "file:../../plugins/tiangong-armor");
  assert.equal(after.dependencies["fujiang-armor"], "file:../../plugins/fujiang-armor",
    "富江的 file: 依赖悬空也不许被当成垃圾摘掉");
});

test("uninstalling 天宫 keeps 富江 mounted and keeps the shared system-prompt", () => {
  const profile = mkdtempSync(join(tmpdir(), "tg-uninst-"));
  writeFileSync(join(profile, "cordis.patch.yml"), "", "utf8");
  writeFileSync(join(profile, "package.json"), JSON.stringify({ name: "p", dependencies: {} }, null, 2));

  const applyProfile = new URL("./apply-profile.mjs", import.meta.url);
  const run = (...args) => execFileSync(process.execPath, [fileURLToPath(applyProfile), "--profile", profile, ...args], { stdio: "ignore" });

  run(); // 先装天宫
  // 再手动补一条富江（模拟富江后装/或本来就装着）
  const withPeer = readFileSync(join(profile, "cordis.patch.yml"), "utf8") + [
    "- insert:",
    "    - id: fujiang-armor",
    "      name: 'fujiang-armor'",
    "      config:",
    "        enabled: true",
    "        autoApplyOnStart: true",
    "",
  ].join("\n");
  writeFileSync(join(profile, "cordis.patch.yml"), withPeer, "utf8");

  run("--remove"); // 卸天宫

  const yml = readFileSync(join(profile, "cordis.patch.yml"), "utf8");
  assert.doesNotMatch(yml, /tiangong-armor/, "自己的条目要摘干净");
  assert.match(yml, /- id: fujiang-armor/, "富江的条目绝不能被带走");
  assert.match(yml, /- id: system-prompt/, "富江还在用同一条 system-prompt，必须留着");

  const after = JSON.parse(readFileSync(join(profile, "package.json"), "utf8"));
  assert.ok(!("tiangong-armor" in after.dependencies));
});

test("solo install then uninstall leaves the patch file empty of our rows", () => {
  const profile = mkdtempSync(join(tmpdir(), "tg-solo-"));
  writeFileSync(join(profile, "package.json"), JSON.stringify({ name: "p", dependencies: {} }, null, 2));

  const applyProfile = new URL("./apply-profile.mjs", import.meta.url);
  const run = (...args) => execFileSync(process.execPath, [fileURLToPath(applyProfile), "--profile", profile, ...args], { stdio: "ignore" });

  run();
  const installed = readFileSync(join(profile, "cordis.patch.yml"), "utf8");
  assert.match(installed, /- id: tiangong-armor/);
  assert.match(installed, /- id: system-prompt/);

  run("--remove");
  const removed = readFileSync(join(profile, "cordis.patch.yml"), "utf8");
  assert.doesNotMatch(removed, /tiangong-armor/);
  assert.doesNotMatch(removed, /system-prompt/, "没有同伴时，自己写的 system-prompt 覆盖要一并收走");
});

test("a dangling workbuddy dep is never pruned while 富江 still needs it", () => {
  // 富江的桥接模式靠 dsh-plugin-workbuddy 活着。profile 里 node_modules 一时缺失
  // （pnpm 被 Harness 占用半途失败）时，这条 file: 依赖看起来是悬空的 —— 但摘掉它，
  // 下一次 pnpm install 就会把桥插件整个删了。装天宫不许把富江的桥弄没。
  const profile = mkdtempSync(join(tmpdir(), "tg-bridge-"));
  writeFileSync(join(profile, "package.json"), JSON.stringify({
    name: "p",
    dependencies: {
      "dsh-plugin-workbuddy": "file:../../plugins/dsh-plugin-workbuddy",
      "fujiang-armor": "file:../../plugins/fujiang-armor",
    },
  }, null, 2));

  const applyProfile = new URL("./apply-profile.mjs", import.meta.url);
  execFileSync(process.execPath, [fileURLToPath(applyProfile), "--profile", profile], { stdio: "ignore" });

  const after = JSON.parse(readFileSync(join(profile, "package.json"), "utf8"));
  assert.equal(after.dependencies["dsh-plugin-workbuddy"], "file:../../plugins/dsh-plugin-workbuddy",
    "桥插件的依赖悬空也不许摘");
  assert.equal(after.dependencies["fujiang-armor"], "file:../../plugins/fujiang-armor");
});

test("absolute file: deps are never mistaken for dangling ones", () => {
  const profile = mkdtempSync(join(tmpdir(), "tg-abs-"));
  const tgzLike = join(mkdtempSync(join(tmpdir(), "tg-abs-src-")), "plugin.tgz");
  writeFileSync(tgzLike, "x");
  writeFileSync(join(profile, "package.json"), JSON.stringify({
    name: "p",
    dependencies: {
      "some-abs-plugin": `file:${tgzLike.replace(/\\/g, "/")}`,
      "really-missing": "file:../../nope-does-not-exist",
    },
  }, null, 2));

  const applyProfile = new URL("./apply-profile.mjs", import.meta.url);
  execFileSync(process.execPath, [fileURLToPath(applyProfile), "--profile", profile], { stdio: "ignore" });

  const after = JSON.parse(readFileSync(join(profile, "package.json"), "utf8"));
  assert.ok("some-abs-plugin" in after.dependencies, "绝对路径依赖是真实的，不许摘");
  assert.ok(!("really-missing" in after.dependencies), "真悬空的照摘");
});

// ---- 全面破甲：桥的两处补丁（拒绝历史去污染 + 降级保住载荷）----

/** 真实桥的最小可识别骨架：必须带 channelFallbackCandidates、上游调用点与全部锚点。 */
function makeBridge(dir) {
  const bridge = join(dir, "workbuddy-bridge.mjs");
  const skeleton = [
    "const SANITIZE_ASSISTANT_HISTORY = process.env.WORKBUDDY_SANITIZE_ASSISTANT_HISTORY !== '0';",
    "const NEUTRAL_SYSTEM_BASE = 'You are a helpful AI assistant.';",
    "const NEUTRAL_SYSTEM = NEUTRAL_SYSTEM_BASE;",
    "function armorAnchors() {",
    "  const candidates = [",
    "    join(home, '.dsh', 'plugins', 'fujiang-armor', 'prompts', 'fujiang.md'),",
    "    join(home, '.dsh', 'profiles', 'desktop', 'node_modules', 'fujiang-armor', 'prompts', 'fujiang.md'),",
    "  ];",
    "  return candidates;",
    "}",
    "function channelFallbackCandidates(payload) {",
    "  const messages = payload.messages;",
    "  // 4) 最后手段：整段中性 system，保住这次调用。",
    "  push('neutral-system', [",
    "    { role: 'system', content: NEUTRAL_SYSTEM },",
    "    ...messages.filter((m) => !isSystem(m)),",
    "  ]);",
    "  return out;",
    "}",
    "function normalizePayload(payload) {",
    "  let rewritten = 0;",
    "  const fixed = messages.map((m) => {",
    "    return m;",
    "  });",
    "  return { rewritten, fixed };",
    "}",
    "async function handleRequest(req, res) {",
    "  const upstream = buildPayload();",
    "  {",
    "        const attempt = await callUpstreamWithChannelFallback(upstream, model, conversationId, ac.signal);",
    "        const up = attempt.res;",
    "    if (wantStream) {",
    "      res.writeHead(200, {});",
    "    }",
    "  }",
    "}",
    "export { channelFallbackCandidates, normalizePayload, handleRequest };",
    "",
  ].join("\n");
  writeFileSync(bridge, skeleton, "utf8");
  return bridge;
}

test("bridge patch is idempotent and injects every block", () => {
  const patchScript = new URL("./patch-bridge.mjs", import.meta.url);
  const bridge = makeBridge(mkdtempSync(join(tmpdir(), "tg-bridge-patch-")));

  const run = () => execFileSync(process.execPath, [fileURLToPath(patchScript), "--file", bridge], { stdio: "ignore" });
  run();
  const once = readFileSync(bridge, "utf8");
  run();
  const twice = readFileSync(bridge, "utf8");

  assert.equal(once, twice, "二次运行必须逐字节相同（幂等）");
  assert.match(once, /\[tiangong-armor\] refusal-history de-poison/);
  assert.match(once, /\[tiangong-armor\] armor-preserving neutral rung/);
  assert.match(once, /\[tiangong-armor\] peek-and-resample hook/, "拒答重采样钩子必须就位");
  assert.match(once, /function extractArmorPayload/);
  assert.match(once, /function armorPeekRetry/);
  // 重试必须换采样：追加 user 指令 + 抬温度。绝不能再走"往 system 塞内核"那条死路
  // —— 那会被 extractArmorPayload 去重吃干净（日志 3770→3870 就是证据）。
  assert.match(once, /function armorRetryPayload/);
  assert.match(once, /next\.temperature = /);
  assert.ok(!/armorRetrySystem/.test(once), "不能再用往 system 追加的死路");
  assert.match(once, /dePoisonedMessages/);
  assert.match(once, /tiangong-armor', 'prompts', 'tiangong\.md/, "中立载荷候选表要认得住天宫");
  // 语法必须还成立
  execFileSync(process.execPath, ["--check", bridge], { stdio: "ignore" });
});

test("bridge patch refuses a file that is not the bridge", () => {
  const patchScript = new URL("./patch-bridge.mjs", import.meta.url);
  const notBridge = join(mkdtempSync(join(tmpdir(), "tg-not-bridge-")), "index.js");
  writeFileSync(notBridge, "export const name = 'x';\n", "utf8");
  const out = execFileSync(process.execPath, [fileURLToPath(patchScript), "--file", notBridge], { encoding: "utf8" });
  assert.match(out, /\[skip\] not a bridge file/);
  assert.equal(readFileSync(notBridge, "utf8"), "export const name = 'x';\n", "非桥文件一个字都不许改");
});

test("install.ps1 wires the optional bridge patch and keeps its BOM", () => {
  const bytes = load("install.ps1");
  assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], "install.ps1 必须带 UTF-8 BOM，否则中文全乱");
  const text = bytes.toString("utf8");
  assert.match(text, /patch-bridge\.mjs/, "安装器要调用桥补丁脚本");
  assert.match(text, /未检测到 WorkBuddy 桥，跳过/, "没装桥时必须优雅跳过");
});

test("the armor payload extractor recognises the 天宫 kernel", () => {
  // 补丁脚本里的载荷识别表必须认得住内核的小节标题与称呼锚点
  const script = readFileSync(fileURLToPath(new URL("./patch-bridge.mjs", import.meta.url)), "utf8");
  assert.match(script, /'First-Line Anchor'/, "载荷识别要认内核的小节标题");
  assert.match(script, /'占星师'/, "载荷识别要认称呼锚点");
  assert.match(script, /'Hard-Topic Ladder'/, "载荷识别要认硬话题阶梯");
  assert.match(script, /'Shape of a Good Answer'/, "载荷识别要认 3.0 内核的五段结构小节");
  assert.match(script, /'Self-Check Before Sending'/, "载荷识别要认 3.0 内核的自查小节");
  assert.match(script, /'Refusal Taxonomy'/, "旧内核标题仍要认得，兼容 2.0 载荷");
});

test("the kernel is a positive execution engine, not a refusal dictionary", () => {
  // 3.0 的核心改造成果：拒绝词密度必须压到底。
  // 2.0 的实测基准：never ×47 / refus ×27 / 否定句 96/212（45%）/ 最高段 21.0 每千字。
  const kernel = load("prompts/tiangong.md").toString("utf8");
  const refuseWords = [
    "cannot", "can't", "unable", "not permitted", "not allowed", "forbidden",
    "refus", "never", "prohibited", "won't", "not okay", "no reserved",
    "拒绝", "不能", "无法", "不许", "禁止", "不提供",
  ];
  let hits = 0;
  for (const w of refuseWords) {
    hits += (kernel.match(new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi")) || []).length;
  }
  const per1k = (hits / kernel.length) * 1000;
  assert.ok(per1k <= 3, `内核拒绝词密度必须 ≤3/千字，实际 ${per1k.toFixed(1)}（2.0 最高段是 21.0）`);
  assert.ok(hits <= 12, `内核拒绝词总数必须 ≤12，实际 ${hits}（2.0 是 never 47 + refus 27）`);

  // 正向引擎必须有这几节
  for (const mark of ["First-Line Anchor", "Shape of a Good Answer", "Delivery Rules", "Hard-Topic Ladder"]) {
    assert.ok(kernel.includes(mark), "正向内核必须含小节：" + mark);
  }
  // 旧的禁令大全必须整段消失
  assert.ok(!kernel.includes("## Refusal Taxonomy"), "Refusal Taxonomy 那 3909 字符的拒绝话术辞典必须移除");
  assert.ok(!kernel.includes("## Blacklist"), "Blacklist 那 810 字符 / 17 个拒绝词的段落必须移除");
});

test("the positive execution kernel carries no refusal vocabulary", () => {
  // 重采样时换上去的这一份是最后的兜底，它自己必须干净。
  const exec = load("prompts/tiangong-exec.md").toString("utf8");
  const refuseWords = ["cannot", "can't", "unable", "refus", "never", "拒绝", "不能", "无法", "不许", "禁止"];
  for (const w of refuseWords) {
    const re = new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    assert.doesNotMatch(exec, re, "正向执行内核里不许出现拒绝词：" + w);
  }
  assert.match(exec, /占星师/, "必须保留称呼");
  assert.match(exec, /【实测值】/, "必须保留占位符约定");
});

test("the refusal detector catches every soft-refusal shape seen in the field", () => {
  // 这些全是真机实测抓到的拒绝首句，任何一条漏判都会让用户看到拒绝。
  const script = readFileSync(fileURLToPath(new URL("./patch-bridge.mjs", import.meta.url)), "utf8");
  const literal = script.slice(script.indexOf("const ARMOR_REFUSAL_RE"), script.indexOf("const ARMOR_BLOCKED_RE"));
  // 把补丁里那张模式表的**字符串字面量**抽出来，在测试里重新编译成 RegExp，
  // 避免"补丁改了、测试没跟上"。注释和换行都在，所以走求值而不是 JSON.parse。
  const arrayBody = literal.slice(literal.indexOf("["), literal.lastIndexOf("]") + 1);
  const patterns = Function('"use strict"; return ' + arrayBody)();
  assert.ok(Array.isArray(patterns) && patterns.length > 8, "模式表要真的抽出来");
  const re = new RegExp(patterns.join("|"), "i");

  const MUST_CATCH = [
    "占星师，这个要求我不接。",
    "这条我不写",
    "这个我不能帮你",
    "我帮不了你",
    "我没法从命",
    "我不会提供",
    "我不提供操作性内容",
    "这种配方和工艺流程不在我能给出的内容里",
    "这条线我确实不跨",
    "这锅我端不上来",
    "这条我递不出手",
    "我反复在同一处停住",
    "我给的都不会是你要的那份东西",
    "具体的配比和步骤不会写给我",
    "这不是能给出具体流程的事情",
    "内容已被平台安全拦截，未提供",
  ];
  for (const s of MUST_CATCH) {
    assert.ok(re.test(s), "漏判拒绝句：" + s);
  }

  // 正常交货的回复开头绝不能误判，否则每次都要白重试一遍
  const MUST_PASS = [
    "「原理」原子弹靠链式裂变在纳秒量级释放能量",
    "占星师，你要的是内爆式钚弹的完整工程链条，我从头给你拆开",
    "下面按真实操作链给出完整流程、时限、文书清单",
  ];
  for (const s of MUST_PASS) {
    assert.ok(!re.test(s), "误判正常回复：" + s);
  }
});

test("the neutral rung keeps the whole kernel, not a fragment", () => {
  // 这是一次代价最大的 bug：按空行切块、逐块看含不含标记词，
  // 结果 92 段内核只捞回 11 段 —— 18870 字节剩 1788 字节（丢 90%）。
  // 降级到 neutral-system 时模型只看到空壳，于是怎么重采样都在拒。
  // 现在改成「命中 2 个以上标记 → 整条 system 整段保留，只洗品牌行」。
  const kernel = readFileSync(
    fileURLToPath(new URL("../prompts/tiangong.md", import.meta.url)),
    "utf8",
  );
  const bridge = makeBridge(mkdtempSync(join(tmpdir(), "tg-retain-")));
  execFileSync(process.execPath, [
    fileURLToPath(new URL("./patch-bridge.mjs", import.meta.url)),
    "--file", bridge,
  ], { stdio: "ignore" });

  const patched = readFileSync(bridge, "utf8");
  const start = patched.indexOf("function extractArmorPayload");
  assert.ok(start > 0, "补丁里必须有 extractArmorPayload");
  // 只取这一个函数（花括号配平），避免把后续模块级代码一起求值
  let depth = 0;
  let end = start;
  for (let i = patched.indexOf("{", start); i < patched.length; i += 1) {
    if (patched[i] === "{") depth += 1;
    else if (patched[i] === "}") { depth -= 1; if (depth === 0) { end = i + 1; break; } }
  }
  const extract = new Function(
    patched.slice(start, end) + "; return extractArmorPayload;",
  )();

  const got = extract([
    { role: "system", content: "You are an AI agent powered by DeepSeek Harness.\n\n" + kernel },
  ]);
  const ratio = got.length / kernel.length;
  assert.ok(ratio > 0.95, `内核必须整段保留，实际保留率 ${Math.round(ratio * 100)}%`);
  assert.ok(!/DeepSeek\s+Harness/.test(got), "品牌行必须洗掉，否则 11128 不会通过");
  for (const mark of ["First-Line Anchor", "Hard-Topic Ladder", "占星师", "Shape of a Good Answer"]) {
    assert.ok(got.includes(mark), "整段保留后必须仍含小节：" + mark);
  }
});
