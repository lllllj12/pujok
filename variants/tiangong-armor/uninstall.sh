#!/usr/bin/env bash
# 天宫破甲卸载脚本（无 WorkBuddy 依赖版）
set -euo pipefail

PLUGIN_NAME="tiangong-armor"
SIBLING_PLUGINS=("fujiang-armor")
TARGET_PLUGINS=("$PLUGIN_NAME")
DSH_ROOT="${DSH_HOME:-$HOME/.dsh}"
PLUGINS_DIR="${DSH_ROOT}/plugins"
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# 配置清理交给 scripts/apply-profile.mjs（与 install.sh 共用同一实现）：按条目
# 判定删除，不会像旧的字符串正则那样把相邻条目一起吃掉，也不会碰富江的条目。
APPLY_PROFILE=""
for cand in "$SRC_DIR/scripts/apply-profile.mjs" "${PLUGINS_DIR}/${PLUGIN_NAME}/scripts/apply-profile.mjs"; do
  if [[ -f "$cand" ]]; then APPLY_PROFILE="$cand"; break; fi
done

echo "==> 查找 profile 配置..."
for name in web default desktop; do
  pDir="${DSH_ROOT}/profiles/${name}"
  if [[ ! -f "${pDir}/package.json" ]]; then continue; fi

  if [[ -n "$APPLY_PROFILE" ]]; then
    node "$APPLY_PROFILE" --profile "$pDir" --plugin "$PLUGIN_NAME" --remove \
      || echo "    [!] apply-profile.mjs 执行失败，请手工删除该插件条目：$pDir"
  else
    echo "    [!] 未找到 apply-profile.mjs，跳过配置清理：$pDir"
  fi

  for old in "${TARGET_PLUGINS[@]}"; do
    rm -rf "${pDir}/node_modules/${old}" 2>/dev/null || true
  done

  (cd "${pDir}" && pnpm install >/dev/null 2>&1 || true)

  # pnpm 在 Harness 运行时会因 os error 32 半途失败，留下空的本地依赖目录。
  # 这里补一下，免得卸载完别的插件反而装不上了。
  for cand in "$SRC_DIR/scripts/heal-node-modules.mjs" "${PLUGINS_DIR}/${PLUGIN_NAME}/scripts/heal-node-modules.mjs"; do
    if [[ -f "$cand" ]]; then node "$cand" --profile "$pDir" >/dev/null 2>&1 || true; break; fi
  done
done

for old in "${TARGET_PLUGINS[@]}"; do
  if [[ -d "${PLUGINS_DIR}/${old}" ]]; then
    rm -rf "${PLUGINS_DIR}/${old}"
    echo "    [OK] 已删除插件目录: ${PLUGINS_DIR}/${old}"
  fi
done

for sib in "${SIBLING_PLUGINS[@]}"; do
  if [[ -d "${PLUGINS_DIR}/${sib}" ]]; then
    echo "    同族插件 ${sib} 保留原样（未触碰）"
  fi
done

echo "==> 天宫破甲卸载完成，请重启 DeepSeek Harness。"
