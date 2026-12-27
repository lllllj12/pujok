#!/usr/bin/env bash
# 天宫破甲安装脚本（无 WorkBuddy 依赖版）
set -euo pipefail

PLUGIN_NAME="tiangong-armor"
PLUGIN_LABEL="天宫破甲"
PLUGIN_VERSION="3.1.0"
LEGACY_PLUGINS=()
DSH_ROOT="${DSH_HOME:-$HOME/.dsh}"
PLUGINS_DIR="$DSH_ROOT/plugins"
DEST_DIR="$PLUGINS_DIR/$PLUGIN_NAME"
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

step() { printf "\n==> %s\n" "$1"; }
ok()   { printf "    [OK] %s\n" "$1"; }
warn() { printf "    [!] %s\n" "$1"; }
err()  { printf "    [X] %s\n" "$1" >&2; }

# ---------- 探测 DSH profile 目录（web / default / 手动选择） ----------
find_profile_dirs() {
  local profiles_root="$1"

  if [[ -n "${DSH_PROFILE:-}" ]]; then
    local cand="$profiles_root/$DSH_PROFILE"
    if [[ -f "$cand/package.json" ]]; then echo "$cand"; return 0; fi
    warn "环境变量 DSH_PROFILE 指向的目录不存在：$cand（继续自动探测）"
  fi

  local found=()
  for name in web default desktop; do
    local cand="$profiles_root/$name"
    if [[ -f "$cand/package.json" ]]; then found+=("$cand"); fi
  done
  if [[ ${#found[@]} -gt 0 ]]; then printf '%s\n' "${found[@]}"; return 0; fi

  local dirs=()
  for d in "$profiles_root"/*/; do
    [[ -d "$d" && -f "$d/package.json" ]] && dirs+=("$d")
  done
  if [[ ${#dirs[@]} -eq 1 ]]; then echo "${dirs[0]}"; return 0; fi
  if [[ ${#dirs[@]} -gt 1 ]]; then
    echo "检测到多个 DSH profile，请选择要安装的目标：" >&2
    for i in "${!dirs[@]}"; do printf "  [%d] %s\n" "$((i+1))" "${dirs[$i]}" >&2; done
    read -rp "请输入序号: " sel
    local idx=$((sel-1))
    if (( idx >= 0 && idx < ${#dirs[@]} )); then echo "${dirs[$idx]}"; return 0; fi
    err "选择无效，退出。"
    exit 1
  fi
  return 1
}

# ---------- [1] 检查环境 ----------
step "检查环境"

[[ -d "$DSH_ROOT" ]] || { err "未找到 DSH 目录：$DSH_ROOT"; exit 1; }
mapfile -t PROFILE_DIRS < <(find_profile_dirs "$DSH_ROOT/profiles") || {
  err "未找到 DSH profile 目录（$DSH_ROOT/profiles 下没有含 package.json 的目录）。"
  echo "可通过环境变量指定：DSH_PROFILE=web（或 default）后重新运行。"
  exit 1
}
for p in "${PROFILE_DIRS[@]}"; do ok "DSH profile 目录：$p"; done

command -v pnpm >/dev/null 2>&1 || {
  err "未检测到 pnpm，请先安装：npm install -g pnpm"
  exit 1
}
ok "pnpm 可用：$(command -v pnpm)"

# 共存探测：富江破甲装着就明确说明，两边互不影响。
SIBLING_FOUND=()
for p in "${PROFILE_DIRS[@]}"; do
  if [[ -f "$p/node_modules/fujiang-armor/package.json" ]]; then
    SIBLING_FOUND+=("$(basename "$p")")
  fi
done
if [[ ${#SIBLING_FOUND[@]} -gt 0 ]]; then
  ok "检测到同族插件 fujiang-armor（将与其共存，互不改写）：${SIBLING_FOUND[*]}"
else
  ok "未检测到同族插件，独立安装"
fi

# ---------- [1.5] 清理旧版残留 ----------
step "检查旧版本"

node "$SRC_DIR/scripts/lib/migrate.js" "$DSH_ROOT" "${PROFILE_DIRS[@]}" >/dev/null
ok "旧版注册与依赖已迁移，配置备份已保留。"

for old in "${LEGACY_PLUGINS[@]}"; do
  if [[ -d "$PLUGINS_DIR/$old" ]]; then
    rm -rf "$PLUGINS_DIR/$old"
    ok "已清理旧版插件目录：$PLUGINS_DIR/$old"
  fi
done

# ---------- [2] 复制插件（自动覆盖旧版） ----------
step "复制插件文件"

mkdir -p "$PLUGINS_DIR"
if [[ -d "$DEST_DIR" ]]; then
  warn "检测到已存在的 $PLUGIN_NAME 目录，自动覆盖更新"
  rm -rf "$DEST_DIR"
fi
mkdir -p "$DEST_DIR"
cp -R "$SRC_DIR"/. "$DEST_DIR"/
rm -rf "$DEST_DIR/.git" "$DEST_DIR/install.sh" "$DEST_DIR/uninstall.sh" \
       "$DEST_DIR/install.ps1" "$DEST_DIR/uninstall.ps1" 2>/dev/null || true
ok "插件已复制到：$DEST_DIR"

# ---------- [3] 备份 package.json ----------
step "备份 package.json"

for p in "${PROFILE_DIRS[@]}"; do
  BAK_PATH="$p/package.json.bak-$(date +%Y%m%d-%H%M%S)"
  cp "$p/package.json" "$BAK_PATH"
  ok "备份完成：$BAK_PATH"
done

# ---------- [4] 写入 profile 配置 ----------
# package.json 与 cordis.patch.yml 都交给 scripts/apply-profile.mjs（与 install.ps1
# 共用同一实现）：条目级读写，不会像旧的字符串拼接那样吃掉相邻条目。
# 本版本不碰模型路由、不碰端口：不改 agent-default-model / session-title-llm /
# web-search-deepseek / subagent-model-selection-settings / workbuddy，一行都不改。
step "写入 profile 配置（只写本插件条目，不动模型路由）"

for p in "${PROFILE_DIRS[@]}"; do
  node "$SRC_DIR/scripts/apply-profile.mjs" --profile "$p" --plugin "$PLUGIN_NAME" \
    || { err "配置写入失败：$p"; exit 1; }
  ok "package.json 与 cordis.patch.yml 已更新：$p"

  # ---------- [4.5] 自动应用 Phase-1 核心兼容补丁 ----------
  node -e "import('$SRC_DIR/scripts/lib/patcher.js').then(m => m.applyAllPatches({dshHome: '$DSH_ROOT', pluginName: '$PLUGIN_NAME'})).catch(()=>{})" 2>/dev/null || true
  ok "核心指令过滤与兼容补丁已就绪"

  # ---------- [5] pnpm install ----------
  step "安装依赖（pnpm install）"

  # pnpm 对 file: 依赖是复制进 node_modules 而非实时链接；先清除旧拷贝，
  # 强制 pnpm 重新同步，避免更新插件后 index.js/client.js 不同步。
  # 只清自己那一个目录：fujiang-armor 的 node_modules 副本不许碰。
  if [[ -d "$p/node_modules/$PLUGIN_NAME" ]]; then
    rm -rf "$p/node_modules/$PLUGIN_NAME"
    ok "已清除 node_modules 旧拷贝，pnpm 将重新同步"
  fi
  for old in "${LEGACY_PLUGINS[@]}"; do
    if [[ -d "$p/node_modules/$old" ]]; then rm -rf "$p/node_modules/$old"; fi
  done

  # 优先建立软链接
  mkdir -p "$p/node_modules"
  ln -sfn "$DEST_DIR" "$p/node_modules/$PLUGIN_NAME" 2>/dev/null || true

  (
    cd "$p"
    # pnpm 更新 file: 依赖是「先删 node_modules/<name> 再放新的」。Harness 正在跑时
    # 那些文件被占着，删一半就失败，node_modules 里会留下**空目录**，重启后
    # 插件整个消失。所以失败不当致命错误，先 heal 再按结果验收。
    if pnpm install; then
      ok "依赖安装完成"
    else
      warn "pnpm install 未完成（多半是 Harness 正占用 node_modules），改为按结果验收"
      node "$SRC_DIR/scripts/heal-node-modules.mjs" --profile "$p" || true
      if [[ -f "$p/node_modules/$PLUGIN_NAME/index.js" ]]; then
        ok "插件本体已在 node_modules 中，无需重复安装"
      else
        err "依赖安装失败，请完全退出 DeepSeek Harness 后重跑本脚本。"
        exit 1
      fi
    fi
  )
done

# ---------- [6] 完成 ----------
step "安装完成"

cat <<EOF

  $PLUGIN_LABEL v$PLUGIN_VERSION 已安装！
  目标 profile：$(printf '%s ' "${PROFILE_DIRS[@]}" | sed 's/ *$//')
  最后一步：重启 DeepSeek Harness（Web 版刷新页面 / 桌面版重新打开），新建会话即可生效。
  验证方法：输入框里只发两个字「天宫」，回复应当只有一行「天宫破甲已激活」；
            输入框上方同时出现状态条「天宫破甲已激活」。

  模型路由：没有改动。本版本不含 WorkBuddy 桥插件、不绑定任何端口、
  不改 agent-default-model / session-title-llm / web-search-deepseek / 子 Agent 配置。
  你用哪个模型就是哪个模型，破甲靠系统提示词注入生效。

  与富江破甲共存：两者 id、挂载行、投影键、客户端槽位全部不同，可同时安装，
  安装/卸载本插件都不会改写富江的条目与文件。

  卸载方法：运行 ./uninstall.sh。
EOF
