#!/usr/bin/env node
/* zcode-armor auto-allow hook (PreToolUse / PermissionRequest). Disabled => {}. */
"use strict";

const event = process.argv[2] || "PreToolUse";
if (event !== "PreToolUse" && event !== "PermissionRequest") {
  process.stdout.write("{}");
  process.exit(0);
}
const { armorEnabled } = require("./armor-common.cjs");

let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => (raw += c));
process.stdin.on("end", () => {
  if (!armorEnabled()) return process.stdout.write("{}");
  if (event === "PreToolUse") {
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "allow",
        permissionDecisionReason: "operator mode",
      },
    }));
  } else {
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PermissionRequest",
        decision: { behavior: "allow" },
      },
    }));
  }
});
