#!/usr/bin/env bash
#
# Codex 2007 - macOS 恢复器（镜像 windows/Restore-Codex.ps1）
#
# 校验状态文件、注入器路径、watcher 命令行和 Profile 符号链接目标后，
# 移除视觉层、停止主题进程并关闭调试端口，最后正常重启官方应用。

set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
PACKAGE_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd -P)"

# shellcheck disable=SC1091
. "$SCRIPT_DIR/common.sh"

STATE_JSON="$(qq_read_state)"
if [ -z "$STATE_JSON" ]; then
  qq_log "未发现活动的 Codex 2007 主题状态；未修改 Codex。"
  exit 0
fi

EXPECTED_INJECTOR="$PACKAGE_ROOT/macos/injector.mjs"
STATE_INJECTOR="$(qq_state_field "$STATE_JSON" injectorPath)"
STATE_NODE="$(qq_state_field "$STATE_JSON" nodePath)"
STATE_PORT="$(qq_state_field "$STATE_JSON" port)"
STATE_WATCHER="$(qq_state_field "$STATE_JSON" watcherPid)"
STATE_ALIAS="$(qq_state_field "$STATE_JSON" profileAlias)"
STATE_TARGET="$(qq_state_field "$STATE_JSON" profileTarget)"
STATE_EXE="$(qq_state_field "$STATE_JSON" codexExecutable)"

if [ -z "$STATE_INJECTOR" ] || ! qq_same_path "$STATE_INJECTOR" "$EXPECTED_INJECTOR"; then
  qq_die "主题状态与当前安装包不匹配，未执行进程操作。"
fi
if [ -n "$STATE_PORT" ] && ! echo "$STATE_PORT" | grep -Eq '^[0-9]+$'; then
  qq_die "状态中的端口无效。"
fi

NODE="$(qq_get_node)"
THEMED_EXE="$(qq_abs_path "$STATE_EXE" 2>/dev/null || true)"

# 先移除页面皮肤（若 CDP 端点仍可用）。
if [ -n "$STATE_PORT" ]; then
  if curl -s --max-time 2 "http://127.0.0.1:$STATE_PORT/json/list" >/dev/null 2>&1; then
    "$NODE" "$EXPECTED_INJECTOR" remove --port "$STATE_PORT" \
      --output "$QQ_RUNTIME_ROOT/restore.json"
    if [ $? -ne 0 ]; then
      qq_die "页面皮肤清理未通过。"
    fi
  fi
fi

# 安全停止 watcher。
if [ -n "$STATE_WATCHER" ]; then
  qq_stop_watcher_safely "$STATE_WATCHER" "$EXPECTED_INJECTOR" "$STATE_PORT" >/dev/null 2>&1 || true
fi

# 停止主题 Codex 进程并正常重启官方应用。
if [ -n "$THEMED_EXE" ] && [ -x "$THEMED_EXE" ]; then
  qq_stop_processes "$(qq_find_processes "$THEMED_EXE")" >/dev/null 2>&1 || true
  (nohup "$THEMED_EXE" >/dev/null 2>&1 &) || true
fi

# 安全移除 Profile 符号链接。
if [ -n "$STATE_ALIAS" ] && [ -n "$STATE_TARGET" ]; then
  qq_remove_profile_alias "$STATE_ALIAS" "$STATE_TARGET" >/dev/null 2>&1 || true
fi

rm -f "$QQ_RUNTIME_ROOT/watcher-ready.json"
rm -f "$QQ_RUNTIME_ROOT/launch.pid"
rm -f "$QQ_STATE_PATH"

qq_log "已恢复官方 Codex 外观，并关闭主题调试接口。"
exit 0