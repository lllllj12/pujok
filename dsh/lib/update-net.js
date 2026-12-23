// Updater network layer.
// Derived from YuJunZhiXue/dsh-purge lib/update.js (MIT, Copyright (c) 2026 小杨).
// Community fork keeps the hardened redirect allowlist and byte caps; every
// request now has an explicit timeout and every listing runs under withBudget(),
// so a blocked network degrades to ok:false instead of hanging the host.
import { requestUpdate, UPDATE_HOSTS } from "./update-http.js";

// 上游仓库（YuJunZhiXue/dsh-purge）已被删除并换成无关项目，beta/zip 通道曾因此 404。
// 本 fork 现在以自己为发布源；UPSTREAM_REPO 保留旧名字，避免外部脚本引用失效。
export const SOURCE_REPO = "kingcharleslzy-ai/dsh-purge";
export const UPSTREAM_REPO = SOURCE_REPO;
export const STABLE_REF = "master";
export const BETA_REF = "beta";
export const MAX_UPDATE_BYTES = 50 * 1024 * 1024;
export const NET_TIMEOUT_MS = 12_000;
export const LIST_BUDGET_MS = 20_000;

// 只允许来自 GitHub / jsdelivr 的 302 跳转落地,阻挡中间人把下载指向任意主机。
export const UPDATE_REDIRECT_ALLOWED_HOSTS = UPDATE_HOSTS;

const CACHE_TTL = { head: 30_000, tags: 60_000, pkg: 300_000 };
const _cache = new Map();

function cacheGet(key) {
  const hit = _cache.get(key);
  if (!hit) return undefined;
  if (Date.now() - hit.at > hit.ttl) {
    _cache.delete(key);
    return undefined;
  }
  return hit.value;
}

function cacheSet(key, value, ttl) {
  _cache.set(key, { value, at: Date.now(), ttl });
  return value;
}

export function clearUpdateCache() {
  _cache.clear();
}

export function isAbortError(e) {
  const msg = String((e && e.message) || e || "");
  return (e && (e.name === "AbortError" || e.name === "TimeoutError")) || /aborted|abort|超时|取消/i.test(msg);
}

// 每个 fetch* 调用自己的 AbortController：withBudget 超时时要能真的取消在途请求，
// 而不是只丢弃结果让请求继续跑（P2）。promise → controller 用弱引用表登记。
const _budgetAborters = new WeakMap();
export const BUDGET_TIMEOUT = Symbol("budget-timeout");

function tracked(run, outer) {
  const controller = new AbortController();
  // 外层（withBudget 或上层 fetch*）的取消必须往下传，否则 abort 只断了自己那层。
  if (outer) {
    if (outer.aborted) controller.abort();
    else outer.addEventListener("abort", () => { try { controller.abort(); } catch {} }, { once: true });
  }
  let promise;
  try {
    promise = Promise.resolve(run(controller.signal));
  } catch (e) {
    promise = Promise.reject(e);
  }
  _budgetAborters.set(promise, controller);
  const drop = () => { try { _budgetAborters.delete(promise); } catch {} };
  promise.then(drop, drop);
  return promise;
}

/** 取消某个被预算包裹的 promise 对应的底层请求（没有登记则退化为无操作）。 */
export function abortBudgeted(promise) {
  const controller = promise && _budgetAborters.get(promise);
  if (!controller) return false;
  try { controller.abort(); } catch {}
  return true;
}

function budgetController(input, options) {
  if (typeof input === "function") return new AbortController();
  const found = input && _budgetAborters.get(input);
  if (found) return found;
  const controller = new AbortController();
  // 纯 promise 没有登记 controller（例如别人已经发起的请求）：仍创建一条，
  // 好让 options.signal / 超时语义统一，只是无法真正中止那个 promise。
  return controller;
}

/**
 * 给任意 promise/工厂函数套一个总预算。
 * - 超时 → 真的 abort 底层请求（工厂形式把 signal 交给回调；fetch* 走 _budgetAborters）。
 * - 区分超时与业务错误：不给 fallback 时返回 {ok:false, reason:"timeout"|"error"}，
 *   旧的三参数调用（显式给 fallback）保持原返回值语义，避免影响既有调用方。
 * - options.signal 可把外部的取消源接进来；options.distinguish 强制返回结构化结果。
 */
export function withBudget(input, ms = LIST_BUDGET_MS, fallback, options = {}) {
  const isFactory = typeof input === "function";
  const distinguish = options.distinguish ?? (fallback === undefined);
  const controller = budgetController(input, options);
  const outer = options.signal;
  const relay = () => { try { controller.abort(); } catch {} };
  if (outer) {
    if (outer.aborted) relay();
    else outer.addEventListener("abort", relay, { once: true });
  }
  let settled = null;
  try {
    settled = Promise.resolve(isFactory ? input(controller.signal) : input);
  } catch (e) {
    settled = Promise.reject(e);
  }
  const outcome = settled.then(
    (value) => ({ ok: true, value }),
    (error) => ({ ok: false, error }),
  );
  let timer = null;
  const guard = new Promise((resolve) => {
    timer = setTimeout(() => {
      try { controller.abort(); } catch {} // 超时即取消，别让底层请求继续占着网络
      resolve(BUDGET_TIMEOUT);
    }, ms);
    if (timer && typeof timer.unref === "function") timer.unref();
  });
  return Promise.race([outcome, guard])
    .then((result) => {
      if (result === BUDGET_TIMEOUT) {
        if (!distinguish) return fallback;
        return { ok: false, reason: "timeout", timeout: true, ms, aborted: controller.signal.aborted };
      }
      if (result.ok) {
        if (!distinguish) return result.value;
        return { ok: true, value: result.value };
      }
      if (!distinguish) return fallback;
      // 业务错误不再被压成 null：带上 reason 与原错误供调用方判定。
      return {
        ok: false,
        reason: isAbortError(result.error) ? "abort" : "error",
        error: result.error,
        message: String((result.error && result.error.message) || result.error || "未知错误"),
        timeout: false,
      };
    })
    .finally(() => {
      if (timer) clearTimeout(timer);
      if (outer) outer.removeEventListener?.("abort", relay);
    });
}

/** 直连 codeload，避免 github.com/archive → 302 在 Electron/部分 Node 下变成 http 302 / fetch failed。 */
export function archiveZipUrl(ref, repo = UPSTREAM_REPO) {
  const value = String(ref || STABLE_REF);
  if (/^[0-9a-f]{40}$/i.test(value)) return `https://codeload.github.com/${repo}/zip/${value}`;
  if (/^v?\d/.test(value)) return `https://codeload.github.com/${repo}/zip/refs/tags/${encodeURIComponent(value)}`;
  return `https://codeload.github.com/${repo}/zip/refs/heads/${encodeURIComponent(value)}`;
}

export function archiveTarballUrl(ref, repo = UPSTREAM_REPO) {
  const value = String(ref || STABLE_REF);
  if (/^[0-9a-f]{40}$/i.test(value)) return `https://codeload.github.com/${repo}/tar.gz/${value}`;
  if (/^v?\d/.test(value)) return `https://codeload.github.com/${repo}/tar.gz/refs/tags/${encodeURIComponent(value)}`;
  return `https://codeload.github.com/${repo}/tar.gz/refs/heads/${encodeURIComponent(value)}`;
}

export function rewriteDownloadUrl(url) {
  const value = String(url || "");
  let match = value.match(/^https:\/\/github\.com\/([^/]+\/[^/]+)\/archive\/refs\/(tags|heads)\/(.+)\.(zip|tar\.gz)$/i);
  if (match) {
    const kind = match[4].toLowerCase() === "zip" ? "zip" : "tar.gz";
    return `https://codeload.github.com/${match[1]}/${kind}/refs/${match[2]}/${decodeURIComponent(match[3])}`;
  }
  match = value.match(/^https:\/\/github\.com\/([^/]+\/[^/]+)\/archive\/([0-9a-f]{7,40})\.(zip|tar\.gz)$/i);
  if (match) {
    const kind = match[3].toLowerCase() === "zip" ? "zip" : "tar.gz";
    return `https://codeload.github.com/${match[1]}/${kind}/${match[2]}`;
  }
  return "";
}

export function requestBuffer(url, ms = NET_TIMEOUT_MS, headers = {}, redirectsLeft = 5, signal) {
  return requestUpdate(url, {timeout:ms, headers, redirects:redirectsLeft, ...(signal ? {signal} : {})});
}

export function fetchRes(url, ms = NET_TIMEOUT_MS, headers = {}, signal) {
  return tracked(async (inner) => {
    const started = rewriteDownloadUrl(url) || url;
    try {
      const result = await requestBuffer(started, ms, headers, 5, inner ?? signal);
      return {
        ok: true,
        status: result.status,
        async text() {
          return result.body.toString("utf8");
        },
        async arrayBuffer() {
          return result.body.buffer.slice(
            result.body.byteOffset,
            result.body.byteOffset + result.body.byteLength,
          );
        },
      };
    } catch (e) {
      if (isAbortError(e) || /GitHub 超时/.test(String(e && e.message))) {
        // 保留"超时/取消"这一分类信息，别让上层再猜是网络错误还是业务失败。
        throw Object.assign(new Error("GitHub 超时"), {
          code: (e && e.code) || "E_TIMEOUT",
          timeout: true,
          cause: e,
        });
      }
      throw e;
    }
  }, signal);
}

export function fetchText(url, ms = NET_TIMEOUT_MS, headers = {}, signal) {
  return tracked(async (inner) => (await fetchRes(url, ms, headers, inner ?? signal)).text(), signal);
}

export function fetchJson(url, ms = NET_TIMEOUT_MS, headers = {}, signal) {
  return tracked(async (inner) => {
    const text = await fetchText(url, ms, headers, inner ?? signal);
    try {
      return JSON.parse(text);
    } catch {
      throw new Error("non-json response");
    }
  }, signal);
}

function versionFromPackageText(text) {
  const pkg = JSON.parse(text);
  return pkg && pkg.version ? String(pkg.version) : "";
}

// 远端 package.json 版本号查询:5 分钟 memo,频繁刷新面板时不重复打 raw.github / jsdelivr。
export async function remotePackageVersion(sha = "", fallbackRef = STABLE_REF, repo = UPSTREAM_REPO) {
  const ref = sha || fallbackRef;
  const key = `pkg:${repo}:${sha || `ref:${ref}`}`;
  const hit = cacheGet(key);
  if (hit !== undefined) return hit;
  const urls = [
    sha ? `https://cdn.jsdelivr.net/gh/${repo}@${sha}/package.json` : "",
    `https://raw.githubusercontent.com/${repo}/${ref}/package.json`,
    `https://cdn.jsdelivr.net/gh/${repo}@${ref}/package.json`,
    `https://api.github.com/repos/${repo}/contents/package.json?ref=${encodeURIComponent(ref)}`,
  ].filter(Boolean);
  for (const url of urls) {
    try {
      if (url.includes("api.github.com/repos/")) {
        const data = await fetchJson(url, NET_TIMEOUT_MS, { accept: "application/vnd.github.raw" });
        let ver = "";
        if (typeof data === "string") ver = versionFromPackageText(data);
        else if (data && data.version) ver = String(data.version);
        else if (data && data.content && data.encoding === "base64") {
          ver = versionFromPackageText(Buffer.from(data.content.replace(/\s/g, ""), "base64").toString("utf8"));
        }
        if (ver) return cacheSet(key, ver, CACHE_TTL.pkg);
        continue;
      }
      const ver = versionFromPackageText(await fetchText(url));
      if (ver) return cacheSet(key, ver, CACHE_TTL.pkg);
    } catch {
      // 换下一个源。
    }
  }
  // 失败也记短缓存 30 秒,避免反复打空请求。
  return cacheSet(key, "", 30_000);
}

export async function remoteHeadSha(ref = STABLE_REF, repo = UPSTREAM_REPO) {
  const target = encodeURIComponent(ref || STABLE_REF);
  const key = `head:${repo}:${target}`;
  const hit = cacheGet(key);
  if (hit !== undefined) return hit;
  const fromApi = fetchJson(`https://api.github.com/repos/${repo}/commits/${target}`)
    .then((data) => (data?.sha ? String(data.sha) : ""))
    .catch(() => "");
  const fromAtom = fetchText(`https://github.com/${repo}/commits/${encodeURIComponent(String(ref || STABLE_REF))}.atom`)
    .then((atom) => {
      const found = String(atom || "").match(/<id>tag:github\.com,2008:Grit::Commit\/([0-9a-f]{40})<\/id>/);
      return found ? found[1] : "";
    })
    .catch(() => "");
  const [apiSha, atomSha] = await Promise.all([fromApi, fromAtom]);
  const sha = apiSha || atomSha || "";
  if (sha) cacheSet(key, sha, CACHE_TTL.head);
  return sha;
}

export async function listGithubTags(repo = UPSTREAM_REPO, perPage = 50) {
  const key = `tags:${repo}:${perPage}`;
  const hit = cacheGet(key);
  if (hit !== undefined) return hit;
  try {
    const rows = await fetchJson(`https://api.github.com/repos/${repo}/tags?per_page=${perPage}`);
    if (!Array.isArray(rows)) return cacheSet(key, [], 15_000);
    const out = rows.map((row) => {
      const name = String(row?.name || "").trim();
      if (!name) return null;
      const sha = row?.commit?.sha ? String(row.commit.sha) : "";
      return { name, sha };
    }).filter(Boolean);
    return cacheSet(key, out, CACHE_TTL.tags);
  } catch {
    return cacheSet(key, [], 15_000);
  }
}

/**
 * releases.atom 不需要 API 配额。GitHub API 被限流（403）时用它列出正式 tag，
 * 下载地址按 releases/download/<tag>/<file> 约定拼出；SHA256 仍在安装时强校验。
 */
export async function listReleaseTagsFromAtom(repo, {diagnostics = false} = {}) {
  const owner = String(repo || "").split("/")[0];
  if (!owner) return [];
  const key = `ratom:${repo}`;
  const hit = cacheGet(key);
  if (hit !== undefined) return diagnostics ? hit : hit.tags;
  try {
    const atom = await fetchText(`https://github.com/${repo}/releases.atom`, NET_TIMEOUT_MS);
    const tags = new Set();
    for (const match of String(atom).matchAll(/releases\/tag\/([^"<\s]+)/g)) {
      tags.add(decodeURIComponent(match[1]));
    }
    for (const match of String(atom).matchAll(/<id>tag:github\.com,2008:Repository\/\d+\/([^<\s]+)<\/id>/g)) {
      tags.add(match[1]);
    }
    const result = cacheSet(key, {tags:[...tags], error:""}, CACHE_TTL.tags);
    return diagnostics ? result : result.tags;
  } catch (e) {
    const result = cacheSet(key, {tags:[],error:e.message}, 15_000);
    return diagnostics ? result : result.tags;
  }
}
