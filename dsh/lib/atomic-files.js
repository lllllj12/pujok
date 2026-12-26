/** Atomic replacement with ordinary POSIX permissions retained (issue #20). */
import path from "node:path";
import { randomUUID } from "node:crypto";
import nodeFs, { constants } from "node:fs";
import { hostFs } from "./extract-asar.js";

// 崩溃耐久性(P2): 写完必须先 fsync 再 rename,否则断电/被杀后可能留下 0 字节正文;
// rename 之后再 fsync 目录(Windows 不支持就当跳过),让目录项本身落盘。
// 同时清扫上次崩溃遗留的 tmp: 命名必须与 temporary() 完全一致,否则永远扫不掉。
const TEMP_NAME_RE =
  /\.\d+\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/i;
export const TEMP_MAX_AGE_MS = 10 * 60 * 1000;
// 这些错误说明该文件系统/平台不支持 fsync 语义(网络盘、FUSE、目录句柄),不是数据损坏。
const FSYNC_UNSUPPORTED = new Set([
  "EINVAL", "ENOSYS", "EPERM", "EACCES", "EBADF", "EISDIR", "ENOTSUP", "EOPNOTSUPP", "EROFS",
]);

function method(io, name) {
  if (io && typeof io[name] === "function") return io[name].bind(io);
  const fallback = nodeFs[name];
  return typeof fallback === "function" ? fallback.bind(nodeFs) : null;
}

function encode(content, encoding) {
  if (typeof content !== "string") {
    if (Buffer.isBuffer(content)) return content;
    if (content instanceof Uint8Array)
      return Buffer.from(content.buffer, content.byteOffset, content.byteLength);
    return Buffer.from(String(content), "utf8");
  }
  const enc = Buffer.isEncoding(String(encoding || "")) ? encoding : "utf8";
  return Buffer.from(content, enc);
}

export function atomicFiles(fs = hostFs, options = {}) {
  const fsp = fs.promises;
  const maxTempAge = options.tempMaxAgeMs ?? TEMP_MAX_AGE_MS;
  const openSync = method(fs, "openSync");
  const closeSync = method(fs, "closeSync");
  const writeSync = method(fs, "writeSync");
  const fsyncSync = method(fs, "fsyncSync") || method(fs, "fdatasyncSync");
  const statSync = method(fs, "statSync");
  const readdirSync = method(fs, "readdirSync");
  const lstatSync = method(fs, "lstatSync");
  const unlinkSync = method(fs, "unlinkSync");
  const modeOf = (file, allowMissing = false) => {
    try { return statSync(file).mode & 0o777; }
    catch (error) {
      if (allowMissing && error.code === "ENOENT") return undefined;
      throw error;
    }
  };
  const temporary = file => `${file}.${process.pid}.${randomUUID()}.tmp`;
  // Windows 上目标文件被面板轮询/杀软短暂打开时，rename 会抛 EPERM/EACCES/EBUSY。
  // extract-asar.js 已有同类退避（renameBusy），这里补齐写状态文件的路径。
  const RENAME_BUSY_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);
  const sleepSync = ms => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };
  function renameSyncRetry(from, to, tries = 5) {
    for (let i = 0; ; i += 1) {
      try { return fs.renameSync(from, to); }
      catch (error) {
        if (!error || !RENAME_BUSY_CODES.has(error.code) || i >= tries - 1) throw error;
        sleepSync(50 * (i + 1));
      }
    }
  }
  async function renameRetry(from, to, tries = 5) {
    for (let i = 0; ; i += 1) {
      try { return await fsp.rename(from, to); }
      catch (error) {
        if (!error || !RENAME_BUSY_CODES.has(error.code) || i >= tries - 1) throw error;
        await new Promise(resolve => setTimeout(resolve, 50 * (i + 1)));
      }
    }
  }

  /** 把已打开的 fd 内容刷到磁盘；不支持 fsync 的环境按平台能力放过，其它错误照旧抛出。 */
  function syncFd(fd) {
    if (typeof fd !== "number" || !fsyncSync) return;
    try { fsyncSync(fd); }
    catch (error) {
      if (!error || !FSYNC_UNSUPPORTED.has(error.code)) throw error;
    }
  }

  /** 先落盘再关句柄：open('r+') 只为 fsync，不会改动字节。 */
  function syncFile(file) {
    if (!openSync) return;
    let fd;
    try { fd = openSync(file, "r+"); }
    catch { try { fd = openSync(file, "r"); } catch { return; } }
    try { syncFd(fd); } finally { try { closeSync?.(fd); } catch {} }
  }

  /** rename 之后刷目录项；Windows 打开目录会失败，直接跳过。 */
  function syncDir(dir) {
    if (!openSync) return;
    let fd;
    try { fd = openSync(dir, "r"); }
    catch { return; }
    try { syncFd(fd); } finally { try { closeSync?.(fd); } catch {} }
  }

  /** 写 tmp：open('wx') → write → fsync → close，确认字节真的在盘上再交给 rename。 */
  function writeTmpSync(tmp, content, encoding, mode) {
    const bytes = encode(content, encoding);
    if (!openSync || !writeSync) {
      fs.writeFileSync(tmp, bytes, { flag: "wx", mode });
      syncFile(tmp);
      return;
    }
    const fd = openSync(tmp, "wx", mode ?? 0o666);
    try {
      let offset = 0;
      while (offset < bytes.length) {
        const written = writeSync(fd, bytes, offset, bytes.length - offset, offset);
        if (!Number.isFinite(written) || written <= 0) break;
        offset += written;
      }
      syncFd(fd);
    } finally {
      try { closeSync?.(fd); } catch {}
    }
  }

  /** 清扫同目录下超过 maxTempAge 的本模块命名 tmp（进程崩溃后的遗留物）。 */
  function sweepStaleTemporaries(dir, now = Date.now()) {
    if (!readdirSync || !unlinkSync) return 0;
    let names;
    try { names = readdirSync(dir); } catch { return 0; }
    let swept = 0;
    for (const name of names) {
      if (!TEMP_NAME_RE.test(String(name))) continue;
      const file = path.join(dir, name);
      try {
        const stat = lstatSync ? lstatSync(file) : statSync(file);
        if (!stat.isFile()) continue;
        const age = now - Number(stat.mtimeMs || 0);
        if (!Number.isFinite(age) || age < maxTempAge) continue;
        unlinkSync(file);
        swept += 1;
      } catch {}
    }
    return swept;
  }

  function atomicWriteSync(file, content, encoding = "utf8", options = {}) {
    const mode = options.exactMode ?? modeOf(file, true) ?? options.mode, tmp = temporary(file);
    const dir = path.dirname(file);
    fs.mkdirSync(dir, { recursive: true });
    sweepStaleTemporaries(dir);
    try {
      writeTmpSync(tmp, content, encoding, mode);
      // writeFile's mode is masked by umask. Apply the exact previous rwx bits
      // before publication, preserving private configs as well as executables.
      if (mode !== undefined) fs.chmodSync(tmp, mode);
      // Callers that guard against a concurrent state change can re-check the
      // target immediately before publication; a throw leaves the old file intact.
      if (typeof options.beforeRename === "function") options.beforeRename();
      renameSyncRetry(tmp, file);
      syncDir(dir);
    } catch (error) {
      try { fs.unlinkSync(tmp); } catch {}
      throw error;
    }
  }
  async function atomicWriteFile(file, content, encoding = "utf8", options = {}) {
    const mode = modeOf(file, true) ?? options.mode, tmp = temporary(file);
    const dir = path.dirname(file);
    await fsp.mkdir(dir, { recursive: true });
    sweepStaleTemporaries(dir);
    try {
      await fsp.writeFile(tmp, encode(content, encoding), { mode, flag: "wx" });
      syncFile(tmp);
      if (mode !== undefined) fs.chmodSync(tmp, mode);
      await renameRetry(tmp, file);
      syncDir(dir);
    } catch (error) {
      try { await fsp.unlink(tmp); } catch {}
      throw error;
    }
  }
  function atomicCopyFileSync(src, dest) {
    const mode = modeOf(src), tmp = temporary(dest);
    const dir = path.dirname(dest);
    fs.mkdirSync(dir, { recursive: true });
    sweepStaleTemporaries(dir);
    try {
      fs.copyFileSync(src, tmp, constants.COPYFILE_EXCL);
      syncFile(tmp);
      fs.chmodSync(tmp, mode);
      renameSyncRetry(tmp, dest);
      syncDir(dir);
    } catch (error) {
      try { fs.unlinkSync(tmp); } catch {}
      throw error;
    }
  }
  async function atomicCopyFile(src, dest) {
    const mode = modeOf(src), tmp = temporary(dest);
    const dir = path.dirname(dest);
    await fsp.mkdir(dir, { recursive: true });
    sweepStaleTemporaries(dir);
    try {
      await fsp.copyFile(src, tmp, constants.COPYFILE_EXCL);
      syncFile(tmp);
      fs.chmodSync(tmp, mode);
      await renameRetry(tmp, dest);
      syncDir(dir);
    } catch (error) {
      try { await fsp.unlink(tmp); } catch {}
      throw error;
    }
  }
  return { atomicWriteSync, atomicWriteFile, atomicCopyFileSync, atomicCopyFile, sweepStaleTemporaries };
}

export const { atomicWriteSync, atomicWriteFile, atomicCopyFileSync, atomicCopyFile } = atomicFiles();
