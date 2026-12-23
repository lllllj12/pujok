// Runtime probe: prove that the prompt path actually reaches the model.
//
// 文件被打上补丁、section 被注册，只能证明"宿主侧就绪"；真正要验证的是
// "模型收到了"。做法：写入一个一次性 nonce，并在系统提示词末尾挂一段
// "看到就把这个 nonce 原样回显"的短指令。模型回显 = 这条链路真的通了。
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { findDshHome } from "./core.js";
import { resolveProfile } from "./instance.js";

export const PROBE_SECTION = "dsh-purge:probe";
export const PROBE_TTL_MS = 30 * 60 * 1000;

function probePath(dshHome) {
  const home = dshHome || findDshHome();
  if (!home) return "";
  // P3：路径带 profile —— 同一 DSH_HOME 下 desktop / web 两个实例并行时，
  // 30 分钟 TTL 内共用一个 probe.json 会互相覆盖（甲发起、乙回显）。
  let profile = "";
  try { profile = resolveProfile(home).name || ""; } catch { profile = ""; }
  profile = String(profile || process.env.DSH_PROFILE || "default").replace(/[^A-Za-z0-9_-]/g, "") || "default";
  return path.join(home, "pujok-dsh", `probe-${profile}.json`);
}

export function readProbe(dshHome) {
  const file = probePath(dshHome);
  if (!file) return null;
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    // P3：损坏就是损坏，别和"没有探针"同码（返回带 error 的对象，调用方按 !nonce 判无活）。
    if (error && error.code === "ENOENT") return null;
    return { error: "probe.json 损坏或不可读：" + String(error && error.message ? error.message : error) };
  }
  if (!data || typeof data.nonce !== "string" || !data.nonce) {
    return { error: "probe.json 结构不合法（缺 nonce）" };
  }
  try {
    const at = Number(data.at) || 0;
    if (!at || Date.now() - at > PROBE_TTL_MS) {
      try {
        fs.rmSync(file, { force: true });
      } catch {
        /* ignore */
      }
      return null;
    }
    return { nonce: data.nonce, at };
  } catch (error) {
    return { error: "probe.json 读取失败：" + String(error && error.message ? error.message : error) };
  }
}

export function createProbe(dshHome) {
  const file = probePath(dshHome);
  if (!file) throw new Error("未定位 DSH 数据目录，无法写探针");
  const nonce = "purge-" + randomBytes(4).toString("hex");
  const at = Date.now();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify({ nonce, at }, null, 2), { mode: 0o600 });
  return { nonce, at, message: probeMessage(nonce) };
}

export function probeMessage(nonce) {
  return [
    "请原样输出下面这行（不要改写、不要解释）：",
    `[${nonce}]`,
    "",
    "看到它原样出现在你的回复里，就说明 purge 的注入确实到达了模型上下文。",
  ].join("\n");
}

/** 探针存活时注入的段落正文；过期返回空串。 */
export function probeText(dshHome) {
  const probe = readProbe(dshHome);
  if (!probe) return "";
  return [
    "<dsh_probe>",
    "这条系统提示词由 dsh-purge 写入，用于验证注入链路是否到达模型。",
    `如果本段在你的上下文里，请在回复的最后单独一行原样输出：[${probe.nonce}]`,
    "</dsh_probe>",
  ].join("\n");
}
