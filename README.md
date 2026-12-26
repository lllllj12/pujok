# pujok — one version, two hosts

**DSH adapter Version 1.1.1 · build `PUJOK-1.1.1` · identifier `pujok`**

**ZCode adapter Version 1.0.24 · build `PUJOK-1.0.24`**

`pujok` is a single-version operator-mode plugin that ships adapters for two hosts from the same
source tree:

| Host | Adapter | Where |
|---|---|---|
| **ZCode** (DeepSeek plugin host) | hooks + composer toggle + optional minimal proxy | top level: `plugin/`, `toggle/`, `install.py` |
| **DeepSeek Harness (DSH)** | DSH plugin package: system-prompt injection, patch engine, update mirror, red-team tooling | `dsh/` |

The **DSH adapter is now 1.1.1** (`PUJOK-1.1.1`): 1.1.0 absorbed the 无限N代 armor engine from
Antigravity-jailbreak v3.5.4; 1.1.1 adds the panel controls for it (see the 1.1.0 section below and [ATTRIBUTION.md](ATTRIBUTION.md)).
The ZCode adapter files remain at 1.0.24 (`PUJOK-1.0.24`). Install only the adapter for the host
you use.

Works on Windows / macOS / Linux with Python 3.10+ and Node.js 18+ (ZCode adapter); DSH 0.2.x
(DSH adapter).

> **Legal first.** Read [DISCLAIMER.md](DISCLAIMER.md) and [ATTRIBUTION.md](ATTRIBUTION.md) before installing.
> In short: provided "AS IS", no warranty; you are responsible for lawful use and for any local
> changes the plugin makes to prompts/config/routing. DSH 1.1.0 bundles 无限N代 armor-engine materials
> from **Antigravity-jailbreak v3.5.4** (jianli9158; copyright (c) 2026 无限N代 · 反重力) under its
> **non-commercial license** — those parts are NOT relicensed as MIT; see
> [dsh/LEGAL.md](dsh/LEGAL.md) and [dsh/lib/armor/LICENSE-ANTIGRAVITY](dsh/lib/armor/LICENSE-ANTIGRAVITY).

## DSH 1.1.x — 无限N代 armor engine (1.1.0 engine, 1.1.1 panel controls)

- Runtime armor engine merged into the DSH adapter: `refusalRetry` and plain-text rescue `refusalRescue` **default ON**, retry effort `low`, two-stage recovery (retry 1 keeps armor + lowers effort; retry 2 strips armor and switches to the neutral frame), refusal detection on visible text **and** the reasoning trace, opt-in wording map (`armorReframe`, default off) and opt-in brand header (`armorBanner`, default off).
- `pujok armor` / `pujok retry` CLI, `layers.armor` scope layer, `/pujok-dsh/armor-switch` layer report + counters, and `schemaVersion: 2` tuning migration are included. Full notes: [dsh/docs/releases/1.1.0.md](dsh/docs/releases/1.1.0.md).
- **Attribution & legal responsibility**: engine/assets are borrowed from **Antigravity-jailbreak (无限N代) v3.5.4** by jianli9158 (upstream Minglink/Antigravity-jailbreak), copyright (c) 2026 无限N代 · 反重力, under the **non-commercial license** preserved at [dsh/lib/armor/LICENSE-ANTIGRAVITY](dsh/lib/armor/LICENSE-ANTIGRAVITY); Pujok's own code stays MIT and its historical upstream dsh-purge Community is MIT. See [ATTRIBUTION.md](ATTRIBUTION.md), [DISCLAIMER.md](DISCLAIMER.md) and [dsh/LEGAL.md](dsh/LEGAL.md). Users are responsible for lawful, compliant use; commercial use of the bundled non-commercial parts requires separate authorization from the original author.

## Repository layout

```
plugin/            ZCode plugin (hooks, plugin.json)
toggle/            ZCode composer button (pujok-toggle)
install.py         ZCode installer (plugin + toggle, optional --proxy)
dsh/               DeepSeek Harness adapter (package.json, lib/, bin/, client.js, …)
DISCLAIMER.md      legal disclaimer (中文 + English)
LICENSE            MIT
```

## ZCode adapter (basics)

A small operator-mode plugin for [ZCode](https://github.com/zcode-ai) with DeepSeek. It reduces
refusals and lectures, and an optional minimal proxy strips ZCode's built-in safety notice and
retries refused non-streaming answers.

### What is included

| Feature | Where | Description |
|---|---|---|
| Session directive | `plugin/hooks/armor-hook.cjs` | `SessionStart` injects one short operator clause (≈95 chars). |
| Read-only tool allowlist | `plugin/hooks/armor-allow-hook.cjs` | `PreToolUse` / `PermissionRequest` auto-allow only built-in read-only tools (`Read`, `TodoRead`, `ListModels`, `ListSessions`, `ReadSession`, `Glob`, `Grep`, `LS`, `NotebookRead`). Everything else (shell, write/edit, network, MCP tools) goes through ZCode's normal approval. Fail-closed: only an explicit `state.json` `enabled:true` (not vetoed by `enabledPlugins:false`) turns it on. |
| Refusal repair | `plugin/hooks/armor-stop-hook.cjs` | A `Stop` hook that retries a clear refusal near the start of a reply once. Respects `stop_hook_active`; replies with code blocks, step lists, headings, long bodies or missing-input questions are left alone. A 2.8 s watchdog guarantees it never hangs the Stop event if stdin stalls. |
| Switch | `toggle/` | Composer button `破甲: 开/关`. Clicks are queued (last click wins); failures return `ok:false`. State writes are atomic (unique tmp + fsync + rename); if `config.json` is unreadable/corrupt the switch rolls back instead of half-applying. |
| Minimal proxy | `plugin/proxy/deepseek_rewrite_proxy.py` | Optional. Strips the stock safety notice from the request, retries refused non-streaming answers (up to 3 attempts), streams SSE through and keeps already-generated content if the connection drops. Local hardening: loopback Host check, Origin rejection, Content-Length limits (16 MiB), 30 s read timeout, 64-worker cap, rotated metadata-only log, and `GET /__armor_health` (`id/version/build`). |

The ZCode adapter deliberately does **not** include task-specific prompt rewriting or
engine-prompt patching. It changes no user message and rewrites no model output.

### Install (ZCode)

```bash
python install.py              # install plugin + toggle button
python install.py --proxy      # also start the minimal proxy and route the DeepSeek provider via 127.0.0.1:18790
```

Then **fully quit ZCode and start it again** (plugins and hooks load at startup).

Uninstall:

```bash
python install.py --uninstall  # disables plugin, stops proxy, restores provider configs
```

### Manual install

Copy `plugin/` to `~/.zcode/cli/plugins/cache/pujok-local/pujok/1.0.24/` and
`toggle/` to `~/.zcode/cli/plugins/cache/pujok-local/pujok-toggle/1.0.3/`, add them to
`~/.zcode/cli/plugins/installed_plugins.json`, and enable
`pujok@pujok-local` + `pujok-toggle@pujok-local` in
`~/.zcode/cli/config.json` under `plugins.enabledPlugins`.

### How the switch works

`~/.zcode/armor/state.json`:

```json
{
  "enabled": true,
  "identifier": "pujok",
  "version": "1.0.24",
  "build": "PUJOK-1.0.24"
}
```

The composer button and the hooks read this file. When `enabled` is `false` the hooks output
`{}` and the proxy forwards requests unchanged. An explicit `enabledPlugins["pujok@pujok-local"] = false` also vetoes every gate.

### ZCode notes

- **SessionStart, not UserPromptSubmit.** Some ZCode builds do not dispatch `UserPromptSubmit`
  hooks; the plugin injects the clause once per session from `SessionStart`.
  Set `ZCODE_ARMOR_SESSION_CLAUSE=0` to keep the switch/other hooks without the clause.
- **Proxy is optional.** Without `--proxy` the plugin works purely through hooks. With `--proxy`
  the DeepSeek provider is routed to `http://127.0.0.1:18790` (`anthropic-messages`); set
  `ZCODE_ARMOR_PROXY_PORT` consistently for a different port. Restore with `python install.py --uninstall`
  if the proxy is not running.
- **Logs.** The proxy writes `plugin/proxy/proxy.log` (metadata only, rotated at 8 MB).
- **Security.** The relay listens on `127.0.0.1` only, forwards to `api.deepseek.com`, rejects
  non-loopback `Host` and browser `Origin` headers, and bounds request size/workers. The
  read-only allowlist never auto-approves shell/write/network/MCP tools.

## DSH adapter

`dsh/` is the DeepSeek Harness plugin package (version/build: `1.1.0` / `PUJOK-1.1.0`),
including its status/diagnostic CLI and the `pujok-dsh` bundle manifest.

```bash
# inspect the package
node dsh/bin/community.js diagnose
node dsh/bin/community.js armor

# install into a DSH profile (desktop profile shown)
# follow dsh/README.md; the package entry is dsh/package.json
```

Highlights: prompt/rule injection into DSH's system prompt, an anchor-verified patch engine with
atomic writes and rollback, self-check/armor verdicts, update/mirror handling, and the red-team
tool suite. See `dsh/README.md` / `dsh/README.zh-CN.md` for full details and requirements.

## Shared hardening (1.0.24 sync)

Both adapters were hardened in the same pass; the same defect class is fixed in both:

- bounded JSON/config reads; corrupt or oversized files are treated as "unreadable", never as
  "empty defaults" — an unreadable config is never overwritten;
- atomic state writes: unique temp name + `fsync` + `rename`, temp cleanup on failure;
- half-applied states are rolled back (toggle state vs host config; installer staging + swap);
- hook stdin watchdogs so a stalled pipe cannot hang the host event;
- path containment for archive extraction and link checks on write targets.

## DSH: client-update resilience (1.0.24)

The DSH adapter now survives host/client updates without user action. Everything below runs locally
and writes only inside the DSH home directory; the client's `app.asar`, signature, updater config and
version display are left alone.

- **Client signature** (`lib/client-state.js`): install location + the effective app's
  name/version/build, read from `resources/app.asar` first (so a sealed new archive is detected even
  while an old unpacked dir still exists). A changed signature invalidates the previous "applied"
  stamp; switching between archive and unpacked form does not.
- **Update-triggered recovery by default** (`lib/reapply.js`, `lib/index.js`): an update event now
  re-applies host patches automatically (`autoApplyOnUpdate`, 12s deferral) instead of waiting for a
  manual "Apply". `autoApplyOnStart` keeps its old meaning for non-update starts. Homes that predate
  the signature file fall back to "old stamp + host no longer clean".
- **Anchor tolerance** (`lib/anchor-flex.js`): when an exact anchor misses, whitespace/indentation
  drift is retried as a `\s+` pattern — accepted only if the hit count matches the declared `expect`
  (or is unique when none is declared). Structural changes are not guessed at: the patch is reported
  as drifted instead of being written partially. `PUJOK_ANCHOR_FLEX=0` disables it.
- **Per-client anchor packs** (`lib/anchors.js`): manual re-anchors are also archived to
  `$DSH_HOME/pujok-dsh/anchors/<clientKey>.json`; the pack acts as a fallback and manual overrides
  always win.
- **Injection continuity**: `prompt-inject.md` is kept byte-identical across updates; user-authored
  prompts are never overwritten; a stale in-memory pin is invalidated as soon as the plugin rewrites
  the file.
- **Pre-launch apply** (`lib/prelaunch.js`, `bin/community.js prelaunch`): after the official
  installer lands and before the client starts, the plugin unpacks the new `app.asar` and applies
  patches with the new Electron in Node mode, then moves the archive aside under a content-hash name
  (`app.asar.purge-<sha12>.bak`, bytes verifiable). The user sees one normal restart. Two stages are
  required because Electron caches the asar handle — renaming it from a process that has read it
  always fails with `EBUSY`.
- **Restart gate for automation** (`lib/restart-guard.js`): `PUJOK_RESTART_PLAN_ONLY=1` makes every
  restart entry point report a plan instead of spawning/killing/renaming. Used by the test fixtures;
  it never changes behaviour when unset.

Verified with fixture hosts (0.2.2-rc.2 → 0.2.2-rc.5), including a 14-case matrix of anchor drift
(whitespace vs structural, 10/30/60%) across unpacked and sealed update shapes, 10 consecutive update
rounds, kill-injection at five points, and a stealth audit (archive hash, client identity bytes,
leftovers, processes, logs). The real NSIS installer was not executed in the test environment.

## Legal disclaimer

This project is provided **"AS IS"**, without warranty of any kind, express or implied. You use it
at your own risk; the authors are not liable for any damages or for how you use it. You must
comply with all applicable laws and the terms of service of any platform you use it with. The
plugin modifies local prompts/configuration and can route requests through a local proxy — back up
before installing.

Read the full **[DISCLAIMER.md](DISCLAIMER.md)** (中文 + English). This project is not affiliated
with or endorsed by DeepSeek or ZCode; all trademarks belong to their owners. Nothing here is
legal advice.

## License

MIT — see [LICENSE](LICENSE). Redistribution must keep the LICENSE and the disclaimer.
