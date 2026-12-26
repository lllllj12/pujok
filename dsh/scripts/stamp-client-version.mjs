/**
 * 把 client.js 里的界面版本号盖成同包 package.json 的 version。
 *
 * 背景：client.js 是构建产物（src/ 生成），界面版本以前是写死字符串，
 * 重命名/升版时漏改就会永远显示旧号，并让「官方版本 X；界面 Y」横幅恒亮。
 *
 * 现在 client.js 里带一行标记：
 *   var PUJOK_UI_VERSION = "0.0.0";   // 0.0.0 = 未盖章
 * 未盖章时界面直接显示后端版本、不做一致性比对；盖章后才比对。
 *
 * 用法：
 *   node scripts/stamp-client-version.mjs            # 按 dsh/package.json 盖章
 *   node scripts/stamp-client-version.mjs --check    # 只校验，不写盘（CI/发布前用）
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const clientPath = join(root, "client.js");
const pkgPath = join(root, "package.json");
const CHECK = process.argv.includes("--check");

const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
const version = String(pkg.version || "").trim();
if (!/^\d+\.\d+\.\d+/.test(version)) {
  console.error(`✖ package.json 的 version 不像版本号: ${JSON.stringify(version)}`);
  process.exit(2);
}

const LINE = /var PUJOK_UI_VERSION = "([^"]*)";/;
const client = readFileSync(clientPath, "utf8");
const hit = LINE.exec(client);
if (!hit) {
  console.error("✖ client.js 里找不到 PUJOK_UI_VERSION 标记行");
  console.error("  先跑一次 tools/fix-ui-version.mjs（或从头重建 client.js）再盖章。");
  process.exit(3);
}

const current = hit[1];
if (current === version) {
  console.log(`✓ 界面版本已盖章: ${version}`);
  process.exit(0);
}

if (CHECK) {
  console.error(`✖ 界面版本与 package.json 不一致：client.js=${current} package.json=${version}`);
  console.error("  跑 node scripts/stamp-client-version.mjs 修掉。");
  process.exit(4);
}

const next = client.replace(LINE, `var PUJOK_UI_VERSION = "${version}";`);
writeFileSync(clientPath, next);
console.log(`✓ 界面版本盖章: ${current} → ${version}`);
