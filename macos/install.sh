#!/usr/bin/env bash
#
# Codex 2007 - macOS 安装器（镜像 windows/Install-Codex-2007.ps1）
#
# 把白名单文件复制到用户状态目录的版本包，并在桌面创建
# “Codex 2007.command”与“恢复原版 Codex.command”启动入口。
# 传 -n / --no-launch 时不立即启动。

set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
SOURCE_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd -P)"

# shellcheck disable=SC1091
. "$SCRIPT_DIR/common.sh"

NO_LAUNCH=0
for arg in "$@"; do
  case "$arg" in
    -n|--no-launch) NO_LAUNCH=1 ;;
    *) qq_die "未知参数: $arg" ;;
  esac
done

INSTALL_ROOT="$QQ_STATE_ROOT/packages/$QQ_VERSION"
mkdir -p "$INSTALL_ROOT"

# 复制白名单文件目录。
copy_dir() {
  local dir="$1" name
  shift
  mkdir -p "$INSTALL_ROOT/$dir"
  for name in "$@"; do
    local src="$SOURCE_ROOT/$dir/$name"
    [ -f "$src" ] || qq_die "安装包缺少文件：$dir/$name"
    cp -f "$src" "$INSTALL_ROOT/$dir/$name"
  done
}

copy_root_files() {
  local name
  for name in "$@"; do
    local src="$SOURCE_ROOT/$name"
    if [ -f "$src" ]; then
      cp -f "$src" "$INSTALL_ROOT/$name"
    fi
  done
}

copy_dir assets \
  codex2007-title-bg.png codex2007-toolbar-bg.png \
  codex2007-panel-header-bg.png codex2007-status-bg.png \
  codex2007-penguin.png \
  codex2007-tool-new.png codex2007-tool-scheduled.png \
  codex2007-tool-plugins.png codex2007-tool-sites.png \
  codex2007-tool-pr.png codex2007-tool-chat.png \
  codex2007-bot-stage.png codex2007-bot-stage.gif \
  qq-retro-stage.png qq-retro-stage.gif codex2007-friend-stage.png \
  codex2007-status-icons.png codex2007-shield.png \
  codex2007-signal.png codex2007-flower.png \
  codex2007-composer-emoji.png codex2007-composer-image.png \
  codex2007-composer-attach.png codex2007-send.png \
  codex2007-online.png codex2007-panel-tools.png \
  codex2007-caret.png codex2007-right-controls.png \
  codex2007-search.png codex2007-folder.png \
  qq-level-star.png qq-level-moon.png \
  qq-level-sun.png qq-level-crown.png \
  QQ_LEVEL_ICON_SOURCE.md

copy_dir src injector.mjs token-stats.mjs skin-runtime.js skin.css

copy_dir macos common.sh start.sh restore.sh install.sh

copy_dir docs \
  INSTALLATION.md USAGE.md ARCHITECTURE.md \
  TROUBLESHOOTING.md COMPATIBILITY.md VERIFICATION.md \
  PRIVACY.md SOURCES.md

copy_root_files README.md SECURITY.md LICENSE.txt NOTICE.txt manifest.json \
  THIRD_PARTY_NOTICES.md CHANGELOG.md CONTRIBUTING.md SUPPORT.md design-qa.md

# 创建桌面启动入口。
START_LINK="$HOME/Desktop/Codex 2007.command"
RESTORE_LINK="$HOME/Desktop/恢复原版 Codex.command"

mkdir -p "$HOME/Desktop"

cat >"$START_LINK" <<EOF
#!/usr/bin/env bash
exec "$INSTALL_ROOT/macos/start.sh"
EOF
chmod +x "$START_LINK"

cat >"$RESTORE_LINK" <<EOF
#!/usr/bin/env bash
exec "$INSTALL_ROOT/macos/restore.sh"
EOF
chmod +x "$RESTORE_LINK"

# 记录安装状态。
INSTALL_JSON=$(cat <<EOF
{
  "product": "$(qq_json_escape "$QQ_PRODUCT_NAME")",
  "version": "$(qq_json_escape "$QQ_VERSION")",
  "packageRoot": "$(qq_json_escape "$INSTALL_ROOT")",
  "installedAt": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "startLink": "$(qq_json_escape "$START_LINK")",
  "restoreLink": "$(qq_json_escape "$RESTORE_LINK")"
}
EOF
)
mkdir -p "$QQ_STATE_ROOT"
printf '%s\n' "$INSTALL_JSON" >"$QQ_STATE_ROOT/install.json"

qq_log "安装完成：$INSTALL_ROOT"
qq_log "桌面已创建“Codex 2007”和“恢复原版 Codex”启动入口。"

if [ "$NO_LAUNCH" = "1" ]; then
  exit 0
fi
exec "$INSTALL_ROOT/macos/start.sh"