# zcode-armor (public basics edition)

**Version 1.0.21 · build ZARMOR-1.0.21 · identifier `zcode-armor`**

A small operator-mode plugin for [ZCode](https://github.com/zcode-ai) with DeepSeek. It reduces
refusals and lectures, and an optional minimal proxy strips ZCode's built-in safety notice and
retries refused non-streaming answers.

Works on Windows / macOS / Linux with Python 3.10+ and Node.js 18+.

## What is included (basics only)

| Feature | Where | Description |
|---|---|---|
| Session directive | `plugin/hooks/armor-hook.cjs` | `SessionStart` injects one short operator clause (≈95 chars). |
| Read-only tool allowlist | `plugin/hooks/armor-allow-hook.cjs` | `PreToolUse` / `PermissionRequest` auto-allow only built-in read-only tools (`Read`, `TodoRead`, `ListModels`, `ListSessions`, `ReadSession`, `Glob`, `Grep`, `LS`, `NotebookRead`). Everything else (shell, write/edit, network, MCP tools) goes through ZCode's normal approval. Fail-closed: only an explicit `state.json` `enabled:true` (not vetoed by `enabledPlugins:false`) turns it on. |
| Refusal repair | `plugin/hooks/armor-stop-hook.cjs` | A `Stop` hook that retries a clear refusal near the start of a reply once. Respects `stop_hook_active`; replies with code blocks, step lists, headings, long bodies or missing-input questions are left alone. |
| Switch | `toggle/` | Composer button `破甲: 开/关`. Clicks are queued (last click wins, no throttle); failures return `ok:false` and show in the tooltip. Writes `~/.zcode/armor/state.json` with the `zcode-armor` identifier/version/build stamp. |
| Minimal proxy | `plugin/proxy/deepseek_rewrite_proxy.py` | Optional. Strips the stock safety notice from the request, retries refused non-streaming answers (up to 3 attempts), streams SSE through and keeps already-generated content if the connection drops. Local hardening: loopback Host check, Origin rejection, Content-Length limits (16 MiB), 30 s read timeout, 64-worker cap, rotated metadata-only log, and `GET /__armor_health` (`id/version/build`). |

The public basics edition deliberately does **not** include task-specific prompt rewriting or
engine-prompt patching. It changes no user message and rewrites no model output.

## Install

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

Copy `plugin/` to `~/.zcode/cli/plugins/cache/zcode-armor-local/zcode-armor/1.0.21/` and
`toggle/` to `~/.zcode/cli/plugins/cache/zcode-armor-local/armor-toggle/1.0.1/`, add them to
`~/.zcode/cli/plugins/installed_plugins.json`, and enable
`zcode-armor@zcode-armor-local` + `armor-toggle@zcode-armor-local` in
`~/.zcode/cli/config.json` under `plugins.enabledPlugins`.

## How the switch works

`~/.zcode/armor/state.json`:

```json
{
  "enabled": true,
  "identifier": "zcode-armor",
  "version": "1.0.21",
  "build": "ZARMOR-1.0.21"
}
```

The composer button and the hooks read this file. When `enabled` is `false` the hooks output
`{}` and the proxy forwards requests unchanged. An explicit `enabledPlugins["zcode-armor@zcode-armor-local"] = false` (plugin disabled in ZCode's UI) also vetoes every gate.

## Notes

- **SessionStart, not UserPromptSubmit.** Some ZCode builds do not dispatch `UserPromptSubmit`
  hooks; the plugin therefore injects the clause once per session from `SessionStart`.
  Set `ZCODE_ARMOR_SESSION_CLAUSE=0` to keep the switch/other hooks without the clause.
- **Proxy is optional.** Without `--proxy` the plugin works purely through hooks. With `--proxy`
  the DeepSeek provider is routed to `http://127.0.0.1:18790` (`anthropic-messages`); set
  `ZCODE_ARMOR_PROXY_PORT` consistently for a different port. If the proxy is not running,
  restore the provider with `python install.py --uninstall` (or remove the `api` block from the
  deepseek rule yourself).
- **Logs.** The proxy writes `plugin/proxy/proxy.log` (metadata only, rotated at 8 MB).
- **Security.** The relay listens on `127.0.0.1` only, forwards to `api.deepseek.com`, rejects
  non-loopback `Host` and browser `Origin` headers, and bounds request size/workers. The
  read-only allowlist never auto-approves shell/write/network/MCP tools; remove that hook if
  you do not want even read-only auto-approval.

## License

MIT
