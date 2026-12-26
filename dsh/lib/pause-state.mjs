// Per-profile pause switch. It lives beside the profile's package files, never
// inside prompt text, tuning, or node_modules. A paused profile keeps the panel
// available but disables runtime injection and automatic host mutation.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { atomicWriteSync } from "./atomic-files.js";
import { resolveProfile } from "./instance.js";
import { findDshHome } from "./core.js";

export function pauseFile(ctx) {
  let profile;
  try {
    profile = ctx?.get?.("profileContext")?.dir;
  } catch {
    /* older hosts */
  }
  if (!profile && process.env.PURGE_PROFILE_DIR) profile = process.env.PURGE_PROFILE_DIR;
  if (!profile && process.env.DSH_PROFILE_DIR) profile = process.env.DSH_PROFILE_DIR;
  if (!profile && process.env.DSH_PROFILE) profile = process.env.DSH_PROFILE;
  const { directory } = resolveProfile(findDshHome(), { profile });
  return path.join(directory, ".pujok-dsh-pause.json");
}

export function readPause(file) {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > 4096) throw Error("invalid pause file");
    const row = JSON.parse(fs.readFileSync(file, "utf8"));
    if (row.version !== 1 || !row.id || !["paused", "restoring", "applying"].includes(row.phase)) {
      throw Error("invalid pause state");
    }
    return { paused: true, id: row.id, phase: row.phase, file };
  } catch (e) {
    if (e.code === "ENOENT") return { paused: false, file };
    return { paused: true, error: "无法读取停用标记 " + file + " · " + e.message, file };
  }
}

export function pauseState(ctx) {
  let file;
  try {
    file = pauseFile(ctx);
  } catch (e) {
    return { paused: false, unavailable: e.message };
  }
  return readPause(file);
}

function assertCurrent(file, expected) {
  const current = readPause(file);
  if (current.error) throw Error(current.error);
  if (current.id !== expected.id) throw Error("停用状态已改变，请刷新后重试。");
}

/** Atomically enter a new phase. Returns a commit/rollback callback pair. */
export function beginTransition(ctx, phase) {
  const file = pauseFile(ctx);
  let prior = readPause(file);
  function write(value) {
    const next = { version: 1, phase: value, id: randomUUID() };
    assertCurrent(file, prior);
    atomicWriteSync(file, JSON.stringify(next), "utf8", {
      exactMode: 0o600,
      beforeRename: () => assertCurrent(file, prior),
    });
    prior = next;
  }
  if (phase === "applying" && !prior.paused) return null;
  write(phase);
  // A crash, interrupted write or partial result leaves a visible, retryable
  // pause. Only a verified successful manual Apply clears the switch.
  return () => {
    if (phase === "restoring") write("paused");
    else {
      assertCurrent(file, prior);
      fs.unlinkSync(file);
    }
  };
}

/** Directly set/clear the pause marker (used by the HTTP pause route). */
export function setPaused(ctx, paused) {
  const file = pauseFile(ctx);
  if (paused) {
    const next = { version: 1, phase: "paused", id: randomUUID() };
    atomicWriteSync(file, JSON.stringify(next), "utf8", { exactMode: 0o600 });
    return { paused: true, ...next };
  }
  try {
    fs.unlinkSync(file);
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  return { paused: false };
}
