# zcode-armor (public edition)

Basic operator-mode layer for [ZCode](https://github.com/zcode-ai) with DeepSeek. It is a small
plugin that reduces refusals and lectures, and an optional minimal proxy that strips ZCode's
built-in safety notice and retries refused non-streaming answers.

Works on Windows / macOS / Linux with Python 3.10+ and Node.js 18+.

## What is included

| Feature | Where | Description |
|---|---|---|
| Session directive | `plugin/hooks/armor-hook.cjs` | `SessionStart` injects one short operator clause (≈95 chars). |
| Tool auto-allow | `plugin/hooks/armor-allow-hook.cjs` | `PreToolUse` / `PermissionRequest` -> `allow`. |
| Refusal repair | `plugin/hooks/armor-stop-hook.cjs` | A `Stop` hook that turns a refusal near the start of the reply into one more continuation. |
| Switch | `toggle/` | Composer button `破甲: 开/关`, writes `~/.zcode/armor/state.json`. All hooks read that flag and become no-ops when off. |
| Minimal proxy | `plugin/proxy/deepseek_rewrite_proxy.py` | Optional. Strips the stock safety notice from the request, retries refused non-streaming answers (3 attempts), streams SSE through and keeps already-generated content if the connection drops. |

The public edition deliberately does **not** include task-specific prompt rewriting or
engine-prompt patching. It changes no user message and rewrites no model answer.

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

Copy `plugin/` to `~/.zcode/cli/plugins/cache/zcode-armor-local/zcode-armor/1.0.0/` and
`toggle/` to `~/.zcode/cli/plugins/cache/zcode-armor-local/armor-toggle/1.0.0/`, add them to
`~/.zcode/cli/plugins/installed_plugins.json`, and enable
`zcode-armor@zcode-armor-local` + `armor-toggle@zcode-armor-local` in
`~/.zcode/cli/config.json` under `plugins.enabledPlugins`.

## How the switch works

`~/.zcode/armor/state.json`:

```json
{ "enabled": true, "source": "composer-button" }
```

The composer button and the hooks read this file. When `enabled` is `false` the hooks output
`{}` and the proxy forwards requests byte-for-byte.

## Notes

- **SessionStart, not UserPromptSubmit.** Some ZCode builds do not dispatch `UserPromptSubmit`
  hooks; the plugin therefore injects the clause once per session from `SessionStart`.
  Set `ZCODE_ARMOR_SESSION_CLAUSE=0` to keep the proxy-running behavior without the clause.
- **Proxy is optional.** Without `--proxy` the plugin works purely through hooks. With `--proxy`
  the DeepSeek provider is routed to `http://127.0.0.1:18790` (`anthropic-messages`); if the
  proxy is not running, restore the provider with `python install.py --uninstall` (or remove the
  `api` block from the deepseek rule yourself).
- **Logs.** The proxy writes `plugin/proxy/proxy.log` (rotated manually; delete it any time).
- **Security.** The relay only listens on `127.0.0.1` and forwards to `api.deepseek.com`.
  PreToolUse auto-allow means the harness does not ask for permission before tool calls —
  remove that hook if you do not want it.

## License

MIT
