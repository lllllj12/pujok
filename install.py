#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Install the public zcode-armor plugin (+ optional minimal proxy) into ZCode.

  python install.py              # plugin + toggle button
  python install.py --proxy      # also start the minimal DeepSeek proxy and route deepseek via it
  python install.py --uninstall  # remove plugin + stop proxy + restore provider configs

What it touches (all under the user's profile):
  ~/.zcode/cli/plugins/cache/zcode-armor-local/zcode-armor/1.0.21/
  ~/.zcode/cli/plugins/cache/zcode-armor-local/armor-toggle/1.0.1/
  ~/.zcode/cli/plugins/installed_plugins.json
  ~/.zcode/cli/config.json                (enabledPlugins)
  ~/.zcode/armor/state.json               (switch, true)
  with --proxy:
    ~/.zcode/v2/provider_config.json and D:\\zcode\\.zcode\\v2\\provider_config.json
    ~/.zcode/armor/provider-state.json    (original api block, restored on uninstall)
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import socket
import subprocess
import sys
import time
import uuid
from pathlib import Path

HERE = Path(__file__).resolve().parent
HOME = Path(os.environ.get("USERPROFILE") or os.environ.get("HOME") or Path.home())
ZCODE = HOME / ".zcode"
CLI = ZCODE / "cli"
STATE = ZCODE / "armor" / "state.json"
PROVIDER_STATE = ZCODE / "armor" / "provider-state.json"
PLUGIN_ID = "zcode-armor@zcode-armor-local"
TOGGLE_ID = "armor-toggle@zcode-armor-local"
ARMOR_ID = "zcode-armor"
VERSION = "1.0.21"
TOGGLE_VERSION = "1.0.1"
ARMOR_BUILD = "ZARMOR-1.0.21"
PROXY_PORT = int(os.environ.get("ZCODE_ARMOR_PROXY_PORT", "18790"))
PROXY_URL = f"http://127.0.0.1:{PROXY_PORT}"
PROVIDERS = [
    ZCODE / "v2" / "provider_config.json",
    Path(r"D:\zcode\.zcode\v2\provider_config.json"),
]


def log(msg: str) -> None:
    print(msg)


def load(path: Path, default):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return default


def save(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp-install")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def install_plugin(src: Path, name: str, version: str) -> Path:
    dst = CLI / "plugins" / "cache" / "zcode-armor-local" / name / version
    if dst.exists():
        shutil.rmtree(dst)
    shutil.copytree(src, dst, ignore=shutil.ignore_patterns("__pycache__", "*.pyc", "proxy.log"))
    # register in installed_plugins.json
    inst = CLI / "plugins" / "installed_plugins.json"
    data = load(inst, {"version": 1, "plugins": []})
    entry_id = f"{name}@zcode-armor-local"
    others = [p for p in data.get("plugins", []) if p.get("id") != entry_id]
    others.append({
        "id": entry_id, "name": name, "marketplace": "zcode-armor-local",
        "version": version, "installPath": str(dst),
        "installedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "updatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "scope": "user", "source": f"./{name}", "cacheTransactionId": uuid.uuid4().hex,
    })
    data["plugins"] = others
    save(inst, data)
    return dst


def enable_config(enabled: bool) -> None:
    cfg_path = CLI / "config.json"
    cfg = load(cfg_path, {})
    ep = cfg.setdefault("plugins", {}).setdefault("enabledPlugins", {})
    ep[PLUGIN_ID] = enabled
    ep[TOGGLE_ID] = enabled
    save(cfg_path, cfg)


def set_state(enabled: bool) -> None:
    save(STATE, {
        "enabled": enabled,
        "identifier": ARMOR_ID,
        "version": VERSION,
        "build": ARMOR_BUILD,
        "source": "install.py",
    })


def proxy_alive() -> bool:
    s = socket.socket()
    s.settimeout(0.4)
    try:
        s.connect(("127.0.0.1", PROXY_PORT))
        return True
    except OSError:
        return False
    finally:
        s.close()


def start_proxy() -> None:
    if proxy_alive():
        log(f"proxy already listening on {PROXY_PORT}")
        return
    script = HERE / "plugin" / "proxy" / "deepseek_rewrite_proxy.py"
    exe = sys.executable
    flags = 0x00000008 | 0x08000000 if os.name == "nt" else 0
    subprocess.Popen([exe, str(script), "--port", str(PROXY_PORT)], cwd=str(script.parent),
                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                     creationflags=flags)
    for _ in range(20):
        time.sleep(0.3)
        if proxy_alive():
            log(f"proxy started on 127.0.0.1:{PROXY_PORT}")
            return
    log(f"proxy did not start; check python and port {PROXY_PORT}")


def stop_proxy() -> None:
    if os.name == "nt":
        ps = (
            "Get-CimInstance Win32_Process | Where-Object { $_.Name -match '^python' -and "
            "$_.CommandLine -like '*deepseek_rewrite_proxy.py*' } "
            "| ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"
        )
        subprocess.run(["powershell", "-NoProfile", "-Command", ps], check=False)
    time.sleep(0.5)


def route_provider(enable: bool) -> None:
    state = load(PROVIDER_STATE, {})
    for path in PROVIDERS:
        if not path.exists():
            continue
        data = load(path, None)
        if not isinstance(data, dict):
            continue
        for rule in (data.get("config") or {}).get("providerConfigRules", {}).get("providerRules", []):
            if rule.get("providerId") != "deepseek":
                continue
            cfg = rule.setdefault("config", {})
            key = str(path)
            if enable:
                if key not in state:
                    api = cfg.get("api")
                    state[key] = {"api_present": isinstance(api, dict), "api": api}
                cfg["api"] = {"type": "anthropic-messages", "baseUrl": PROXY_URL}
            else:
                orig = state.get(key)
                if orig and orig.get("api_present"):
                    cfg["api"] = orig["api"]
                elif isinstance(cfg.get("api"), dict) and cfg["api"].get("baseUrl") == PROXY_URL:
                    cfg.pop("api", None)
        save(path, data)
        log(("provider route -> proxy: " if enable else "provider route -> default: ") + str(path))
    if enable:
        save(PROVIDER_STATE, state)
    elif PROVIDER_STATE.exists():
        PROVIDER_STATE.unlink()


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--proxy", action="store_true", help="also run the minimal proxy and route deepseek via it")
    ap.add_argument("--uninstall", action="store_true")
    args = ap.parse_args()

    if args.uninstall:
        stop_proxy()
        route_provider(False)
        enable_config(False)
        state = load(STATE, {})
        state["enabled"] = False
        save(STATE, state)
        log("uninstalled: plugin disabled, proxy stopped, provider routes restored")
        return

    install_plugin(HERE / "plugin", "zcode-armor", VERSION)
    install_plugin(HERE / "toggle", "armor-toggle", TOGGLE_VERSION)
    enable_config(True)
    set_state(True)
    log(f"installed zcode-armor {VERSION} ({ARMOR_BUILD}) + armor-toggle {TOGGLE_VERSION} into "
        + str(CLI / "plugins" / "cache" / "zcode-armor-local"))
    if args.proxy:
        start_proxy()
        route_provider(True)
    log("restart ZCode to load the plugin. Toggle with the '破甲' composer button or state.json.")
    log("NOTE: in this ZCode build only SessionStart/PreToolUse/Stop hooks are wired for plugin scripts;")
    log("      UserPromptSubmit is not dispatched, so the directive is delivered once per session.")


if __name__ == "__main__":
    main()
