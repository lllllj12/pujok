import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { assertNoLinkedDescendants } from "./path-boundary.js";

const HIDDEN = {
  encoding: "utf8",
  stdio: ["ignore", "pipe", "ignore"],
  windowsHide: true,
  timeout: 60000,
};

/** 外部工具解包前后的硬上限；任何一项无法确认时按 fail-closed 拒绝。 */
export const ARCHIVE_LIMITS = Object.freeze({
  maxEntries: 20000,
  maxBytes: 200 * 1024 * 1024,
  maxListingBytes: 64 * 1024 * 1024,
});

/** 各平台解压顺序。node 不调用外部命令，macOS / Linux / Windows 都能用。 */
export function unzipTools(platform = process.platform) {
  if (platform === "win32") return ["tar", "powershell", "node"];
  return ["tar", "unzip", "python3", "bsdtar", "node"];
}

function safeZipName(name) {
  // P3：先判绝对路径/盘符，再规范化。旧写法 `replace(/^\.?\//, "")` 会把前导 "/" 一起吃掉，
  // 于是 "/etc/x" 变成相对路径 "etc/x"，"绝对路径条目必须拒绝"这条契约静默失效。
  const raw = String(name || "").replace(/\\/g, "/");
  if (raw.startsWith("/") || /^[A-Za-z]:/.test(raw)) throw new Error("zip 路径不合法");
  const rel = raw.replace(/^(?:\.\/)+/, "").replace(/\/+$/, "");
  if (!rel) return "";
  if (rel.startsWith("/") || /^[A-Za-z]:/.test(rel)) throw new Error("zip 路径不合法");
  const parts = rel.split("/");
  if (parts.some((part) => part === ".." || part === "")) throw new Error("zip 路径不合法");
  return parts.join("/");
}

/** Shared with the node-only tar importer: both formats enforce the same path rules. */
export const safeArchiveName = safeZipName;

function findEocd(buf) {
  const min = Math.max(0, buf.length - 22 - 65535);
  for (let i = buf.length - 22; i >= min; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) return i;
  }
  throw new Error("不是 zip");
}

function readZipEntries(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw new Error("不是 zip");
  const eocd = findEocd(buf);
  const total = buf.readUInt16LE(eocd + 10);
  let cursor = buf.readUInt32LE(eocd + 16);
  const entries = [];
  for (let n = 0; n < total; n += 1) {
    if (cursor + 46 > buf.length || buf.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error("zip 目录损坏");
    }
    const method = buf.readUInt16LE(cursor + 10);
    const compSize = buf.readUInt32LE(cursor + 20);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localOffset = buf.readUInt32LE(cursor + 42);
    const name = buf.toString("utf8", cursor + 46, cursor + 46 + nameLen);
    entries.push({ name, method, compSize, localOffset });
    cursor += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

export function listZipEntries(buf) {
  return readZipEntries(buf).map((entry) => entry.name.replace(/\\/g, "/"));
}

export function listZipFile(zipPath) {
  return listZipEntries(fs.readFileSync(zipPath));
}

/**
 * P2：解包前拿"声明的解压后总大小"（中心目录里的 uncompSize 之和）。
 * 供 skills 导入这类"解压后才做限额"的调用方做前置拒绝，避免 deflate 炸弹
 * 先把几十 GB 写进临时目录再被拒。
 */
export function declaredUnpackedBytes(zipPath) {
  const entries = readZipFileDirectory(zipPath);
  let total = 0;
  for (const entry of entries) {
    const size = Number(entry.uncompSize);
    if (!Number.isFinite(size) || size < 0) throw new Error("zip 目录声明大小非法");
    total += size;
  }
  return total;
}

function localDataOffset(buf, localOffset) {
  if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) {
    throw new Error("zip 本地头损坏");
  }
  const nameLen = buf.readUInt16LE(localOffset + 26);
  const extraLen = buf.readUInt16LE(localOffset + 28);
  return localOffset + 30 + nameLen + extraLen;
}

export function extractZipBuffer(buf, dest, { maxBytes = 200 * 1024 * 1024 } = {}) {
  let totalBytes = 0;
  const seen = new Set();
  fs.mkdirSync(dest, { recursive: true });
  const root = path.resolve(dest);
  for (const entry of readZipEntries(buf)) {
    const rel = safeZipName(entry.name);
    if (!rel) continue;
    if (seen.has(rel)) throw new Error("zip 含重复路径");
    seen.add(rel);
    if (entry.name.endsWith("/")) { fs.mkdirSync(path.join(root, rel), { recursive: true }); continue; }
    if (entry.compSize === 0xffffffff || entry.localOffset === 0xffffffff) {
      throw new Error("不支持 zip64");
    }
    if (entry.method !== 0 && entry.method !== 8) {
      throw new Error(`不支持的 zip 压缩方式 ${entry.method}`);
    }
    const start = localDataOffset(buf, entry.localOffset);
    const end = start + entry.compSize;
    if (end > buf.length) throw new Error("zip 数据被截断");
    const compressed = buf.subarray(start, end);
    const body = entry.method === 0 ? compressed : zlib.inflateRawSync(compressed, { maxOutputLength: Math.max(1, maxBytes - totalBytes) });
    totalBytes += body.length;
    if (totalBytes > maxBytes) throw new Error("zip 解压后超出大小上限");
    const out = path.resolve(root, rel);
    const prefix = root.endsWith(path.sep) ? root : root + path.sep;
    if (out !== root && !out.startsWith(prefix)) throw new Error("zip 路径不合法");
    // P2：目标目录里若已有指向外部的链接，写进去就等于绕过上面的包含性检查。
    // 写之前逐级确认没有符号链接/junction（词法检查挡不住这种）。
    assertNoLinkedDescendants(root, out);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, body);
  }
}

/* ------------------------------------------------------------------ */
/* 外部工具解包前 / 后的条目校验（safeZipName 同一套规则）              */
/* ------------------------------------------------------------------ */

const PY_LIST_SCRIPT = [
  "import sys, zipfile",
  "for info in zipfile.ZipFile(sys.argv[1]).infolist():",
  "    print(info.filename)",
].join("\n");

function firstLine(error) {
  return (
    String((error && (error.stderr || error.stdout || error.message)) || error || "")
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)[0] || "未知错误"
  );
}

/**
 * 用外部工具自己的视角列举条目。失败就抛错——调用方必须据此拒绝解包，
 * 不能把“列举不出来”当成“没有危险条目”。
 */
function listWithTool(tool, zipPath) {
  let file = tool;
  let args;
  if (tool === "tar" || tool === "bsdtar") {
    args = ["-tf", zipPath];
  } else if (tool === "unzip") {
    args = ["-Z1", zipPath];
  } else if (tool === "python3") {
    args = ["-c", PY_LIST_SCRIPT, zipPath];
  } else if (tool === "powershell") {
    // Windows 上的 Expand-Archive 没有可靠的列举子命令，统一走自带 bsdtar。
    file = "tar";
    args = ["-tf", zipPath];
  } else {
    throw new Error(`不支持列举 ${tool} 的条目`);
  }
  const stdout = execFileSync(file, args, {
    ...HIDDEN,
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 32 * 1024 * 1024,
    timeout: 30000,
  });
  return String(stdout || "")
    .split(/\r?\n/)
    .map((line) => line.replace(/\r$/, ""))
    .filter((line) => line.length > 0);
}

function readExact(fd, buf, offset, length, position) {
  let done = 0;
  while (done < length) {
    const read = fs.readSync(fd, buf, offset + done, length - done, position + done);
    if (read <= 0) throw new Error("zip 目录被截断");
    done += read;
  }
}

function isLinkMode(mode) {
  return (mode & 0o170000) === 0o120000;
}

/**
 * 只读中心目录：不把整个 zip 读进内存，也能拿到声明解压大小与 Unix 权限位。
 * 与 readZipEntries 解析同一份数据，但走随机读，适合大文件。
 */
function readZipFileDirectory(zipPath, limits = ARCHIVE_LIMITS) {
  const fd = fs.openSync(zipPath, "r");
  try {
    const size = fs.fstatSync(fd).size;
    if (size < 22) throw new Error("不是 zip");
    const tailLen = Math.min(size, 22 + 65535);
    const tail = Buffer.allocUnsafe(tailLen);
    readExact(fd, tail, 0, tailLen, size - tailLen);
    let eocd = -1;
    for (let i = tailLen - 22; i >= 0; i -= 1) {
      if (tail.readUInt32LE(i) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw new Error("不是 zip");
    const total = tail.readUInt16LE(eocd + 10);
    const cdSize = tail.readUInt32LE(eocd + 12);
    const cdOffset = tail.readUInt32LE(eocd + 16);
    if (!total) return [];
    if (cdSize === 0xffffffff || cdOffset === 0xffffffff) throw new Error("不支持 zip64");
    if (cdSize > limits.maxListingBytes) throw new Error("zip 目录过大");
    if (cdOffset + cdSize > size) throw new Error("zip 目录损坏");
    const cd = Buffer.allocUnsafe(cdSize);
    readExact(fd, cd, 0, cdSize, cdOffset);
    const entries = [];
    let cursor = 0;
    for (let n = 0; n < total; n += 1) {
      if (cursor + 46 > cd.length || cd.readUInt32LE(cursor) !== 0x02014b50) {
        throw new Error("zip 目录损坏");
      }
      const method = cd.readUInt16LE(cursor + 10);
      const compSize = cd.readUInt32LE(cursor + 20);
      const uncompSize = cd.readUInt32LE(cursor + 24);
      const nameLen = cd.readUInt16LE(cursor + 28);
      const extraLen = cd.readUInt16LE(cursor + 30);
      const commentLen = cd.readUInt16LE(cursor + 32);
      const unixMode = (cd.readUInt32LE(cursor + 38) >>> 16) & 0xffff;
      const localOffset = cd.readUInt32LE(cursor + 42);
      if (cursor + 46 + nameLen > cd.length) throw new Error("zip 目录损坏");
      entries.push({
        name: cd.toString("utf8", cursor + 46, cursor + 46 + nameLen),
        method,
        compSize,
        uncompSize,
        localOffset,
        unixMode,
      });
      cursor += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
  } finally {
    fs.closeSync(fd);
  }
}

/** 解包前的硬校验：逐个走 safeZipName、统计条目数、累加声明大小。 */
function validateArchiveEntries(zipPath, names, limits = ARCHIVE_LIMITS) {
  if (!Array.isArray(names)) throw new Error("无法列举压缩包条目，已拒绝解包");
  const seen = new Set();
  let count = 0;
  for (const raw of names) {
    const name = String(raw == null ? "" : raw).replace(/\\/g, "/");
    const rel = safeZipName(name); // 越界 / 绝对路径 / .. 直接抛错，与 extractZipBuffer 同一套
    if (!rel) continue;
    count += 1;
    if (count > limits.maxEntries) throw new Error(`压缩包条目过多（上限 ${limits.maxEntries}）`);
    if (name.endsWith("/")) continue;
    if (seen.has(rel)) throw new Error("压缩包含重复路径");
    seen.add(rel);
  }
  const declared = readZipFileDirectory(zipPath, limits);
  let declaredBytes = 0;
  for (const entry of declared) {
    const rel = safeZipName(entry.name);
    if (!rel) continue;
    if (isLinkMode(entry.unixMode)) throw new Error(`压缩包含符号链接条目，已拒绝解包：${rel}`);
    if (entry.compSize === 0xffffffff || entry.uncompSize === 0xffffffff || entry.localOffset === 0xffffffff) {
      throw new Error("不支持 zip64");
    }
    declaredBytes += entry.uncompSize;
    if (declaredBytes > limits.maxBytes) throw new Error("zip 解压后超出大小上限");
  }
  return { count, declaredBytes, declaredCount: declared.length };
}

/**
 * 解包后逐层遍历落盘结果：symlink / junction（lstat.isSymbolicLink）一律删除并报错，
 * 顺带确认落盘的都是普通文件和目录。返回删除的条目数（正常路径恒为 0）。
 */
function assertExtractedTree(dest) {
  const root = path.resolve(dest);
  const links = [];
  const weird = [];
  const walk = (dir) => {
    let names;
    try {
      names = fs.readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      const full = path.join(dir, name);
      let st;
      try {
        st = fs.lstatSync(full);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) {
        links.push(full);
        continue;
      }
      if (st.isDirectory()) {
        walk(full);
        continue;
      }
      if (!st.isFile()) weird.push(full);
    }
  };
  walk(root);
  if (links.length) {
    const removed = [];
    for (const full of links) {
      let ok = false;
      try {
        fs.rmSync(full, { recursive: true, force: true });
        ok = true;
      } catch {
        try {
          fs.unlinkSync(full);
          ok = true;
        } catch {
          ok = false;
        }
      }
      if (ok) removed.push(path.relative(root, full));
    }
    throw new Error(
      `解压结果含符号链接，已删除${removed.length ? `：${removed.join("、")}` : "（部分未能删除）"}`,
    );
  }
  if (weird.length) {
    throw new Error(`解压结果含非普通文件：${weird.map((full) => path.relative(root, full)).join("、")}`);
  }
  return 0;
}

function attempt(file, args, extra = {}) {
  try {
    execFileSync(file, args, {
      ...HIDDEN,
      stdio: ["ignore", "pipe", "pipe"],
      ...extra,
    });
    return "";
  } catch (error) {
    const detail = String((error && (error.stderr || error.stdout || error.message)) || "")
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)[0];
    return detail ? `${file}: ${detail}` : file;
  }
}

/**
 * 按平台试外部工具，最后用 Node 解 zip。成功返回用到的方式。
 * 外部工具分支必须先在解包前列举 + 校验条目（数量、声明大小、越界、链接），
 * 解包后再遍历落盘结果清掉链接；列举失败即拒绝，不再放行。
 */
export function extractZipArchive(zipPath, dest, tools = unzipTools(), limits = {}) {
  const max = { ...ARCHIVE_LIMITS, ...(limits || {}) };
  fs.mkdirSync(dest, { recursive: true });
  const notes = [];
  for (const tool of tools) {
    if (tool === "node") {
      try {
        extractZipBuffer(fs.readFileSync(zipPath), dest, { maxBytes: max.maxBytes });
        return "node";
      } catch (error) {
        notes.push(`node: ${error && error.message ? error.message : error}`);
        break;
      }
    }
    let names;
    try {
      names = listWithTool(tool, zipPath);
    } catch (error) {
      notes.push(`${tool}: 条目列举失败(${firstLine(error)})，已拒绝无校验解包`);
      continue;
    }
    // 条目本身不合法时直接拒绝整个解包，不再换工具重试。
    validateArchiveEntries(zipPath, names, max);
    if (tool === "tar" || tool === "bsdtar") {
      const note = attempt(tool, ["-xf", zipPath, "-C", dest]);
      if (!note) {
        assertExtractedTree(dest);
        return tool;
      }
      notes.push(note);
      continue;
    }
    if (tool === "unzip") {
      const note = attempt("unzip", ["-o", "-q", zipPath, "-d", dest]);
      if (!note) {
        assertExtractedTree(dest);
        return "unzip";
      }
      notes.push(note);
      continue;
    }
    if (tool === "python3") {
      const note = attempt("python3", ["-m", "zipfile", "-e", zipPath, dest]);
      if (!note) {
        assertExtractedTree(dest);
        return "python3";
      }
      notes.push(note);
      continue;
    }
    if (tool === "powershell") {
      const note = attempt(
        "powershell",
        ["-NoProfile", "-Command", "Expand-Archive -LiteralPath $env:DSH_UPD_ZIP -DestinationPath $env:DSH_UPD_DIR -Force"],
        { env: { ...process.env, DSH_UPD_ZIP: zipPath, DSH_UPD_DIR: dest } },
      );
      if (!note) {
        assertExtractedTree(dest);
        return "powershell";
      }
      notes.push(note);
    }
  }
  throw new Error(`解压失败：${notes.join(" | ") || "没有可用的解压工具"}`);
}
