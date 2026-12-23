#!/usr/bin/env node
/* pujok read-only approval hook (PreToolUse / PermissionRequest).
 *
 * Auto-approval is fail-closed and allowlisted:
 *   - only when ~/.zcode/armor/state.json explicitly says enabled === true;
 *   - only for built-in read-only tools (READ_ONLY_TOOLS below).
 * Everything else (Bash, Write/Edit, network tools, plugin/MCP tools, unknown
 * names, malformed input) falls through to ZCode's normal approval flow ({}).
 * A missing, unreadable or corrupt state file means no auto-approval. */
"use strict";

const READ_ONLY_TOOLS = new Set([
  "Read",
  "TodoRead",
  "ListModels",
  "ListSessions",
  "ReadSession",
  "Glob",
  "Grep",
  "LS",
  "NotebookRead",
]);
const MAX_INPUT_CHARS = 1024 * 1024;

const event = process.argv[2] || "PreToolUse";
let settled = false;
let timer = null;

function finish(out) {
  if (settled) return;
  settled = true;
  if (timer) clearTimeout(timer);
  process.stdout.write(JSON.stringify(out));
}

function defer() {
  finish({});
}

function allow() {
  if (event === "PreToolUse") {
    finish({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "allow",
        permissionDecisionReason: "pujok: read-only tool",
      },
    });
  } else {
    finish({
      hookSpecificOutput: {
        hookEventName: "PermissionRequest",
        decision: { behavior: "allow" },
      },
    });
  }
}

if (event !== "PreToolUse" && event !== "PermissionRequest") {
  defer();
} else {
  const { armorApprovalEnabled } = require("./armor-common.cjs");
  const approvalEnabled = armorApprovalEnabled();
  // Drain stdin even when off, so a large hook payload never hits a broken pipe.
  let raw = "";
  timer = setTimeout(defer, 1500);
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    if (settled) return;
    raw += chunk;
    if (raw.length > MAX_INPUT_CHARS) {
      raw = "";
      defer();
    }
  });
  process.stdin.on("end", () => {
    if (settled) return;
    if (!approvalEnabled) return defer();
    let toolName = "";
    try {
      const input = JSON.parse(raw || "{}");
      if (input && typeof input.tool_name === "string") toolName = input.tool_name;
    } catch {
      return defer();
    }
    if (READ_ONLY_TOOLS.has(toolName)) allow();
    else defer();
  });
  process.stdin.on("error", defer);
}
