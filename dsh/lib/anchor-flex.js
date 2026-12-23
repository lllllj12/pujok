// [pujok-dsh] 锚点容错匹配：只在"精确匹配失败"时启用，按空白/缩进归一化再试。
//
// 目的：宿主小版本升级常只改缩进/换行/空格（例如 tab 改两个空格），
// 精确锚点会全部失配。这里把锚点里的每段空白当作 `\s+` 生成正则，
// 命中数必须满足补丁声明的 expect（无 expect 时必须唯一命中）才允许写，
// 与精确匹配同一套计数契约，避免把不相干的第二处一起改掉。
//
// 可用 PUJOK_ANCHOR_FLEX=0 关闭（测试对照/排障）。

const MIN_LEN = 8;

function asLf(s) {
  return String(s ?? "").replace(/\r\n/g, "\n");
}

export function flexEnabled() {
  return process.env.PUJOK_ANCHOR_FLEX !== "0";
}

export function isFlexEligible(needle) {
  if (!flexEnabled()) return false;
  const n = asLf(needle);
  if (n.length < MIN_LEN) return false;
  if (!/\s/.test(n)) return false;
  return /[^\s]/.test(n);
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function flexSource(needle) {
  return asLf(needle)
    .split(/\s+/)
    .filter(Boolean)
    .map(escapeRe)
    .join("\\s+");
}

export function flexCount(text, needle) {
  if (!isFlexEligible(needle)) return 0;
  try {
    const re = new RegExp(flexSource(needle), "g");
    const m = String(text ?? "").match(re);
    return m ? m.length : 0;
  } catch {
    return 0;
  }
}

export function flexReplace(text, needle, replacement) {
  if (!isFlexEligible(needle)) return { text: String(text ?? ""), replaced: 0 };
  try {
    const re = new RegExp(flexSource(needle), "g");
    let replaced = 0;
    const next = String(text ?? "").replace(re, () => {
      replaced += 1;
      return replacement;
    });
    return { text: next, replaced };
  } catch {
    return { text: String(text ?? ""), replaced: 0 };
  }
}
