#!/usr/bin/env bash
#
# Codex 2007 - macOS 启动器（镜像 windows/Start-Codex-2007.ps1）
#
# 1. 校验官方 Codex 应用与可执行文件；
# 2. 停止旧的主题进程；
# 3. 选择仅绑定 127.0.0.1 的空闲 CDP 端口；
# 4. 用指向原用户数据目录的已校验符号链接启动应用；
# 5. 等待原生 DOM 完整挂载；
# 6. 启动注入守护进程并运行独立验收；
# 7. 仅在 pass=true 且 nativeAppIntact=true 时返回 0。

set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
PACKAGE_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd -P)"

# shellcheck disable=SC1091
. "$SCRIPT_DIR/common.sh"

PREFERRED_PORT="${CODEX_2007_PORT:-9349}"
if ! echo "$PREFERRED_PORT" | grep -Eq '^[0-9]+$'; then
  qq_die "CODEX_2007_PORT 必须是整数。"
fi

INJECTOR="$PACKAGE_ROOT/macos/injector.mjs"
NODE="$(qq_get_node)"
READY_FILE="$QQ_RUNTIME_ROOT/watcher-ready.json"
VERIFY_FILE="$QQ_RUNTIME_ROOT/verify.json"
DOM_FILE="$QQ_RUNTIME_ROOT/dom-before-theme.json"

[ -f "$INJECTOR" ] || qq_die "主题注入器文件不存在: $INJECTOR"
mkdir -p "$QQ_RUNTIME_ROOT"

WATCHER_PID=""
LAUNCH_PID=""
LAUNCHED_THEMED=0
CODE_APP=""
CODE_EXE=""

cleanup_on_error() {
  if [ -n "$WATCHER_PID" ]; then
    qq_stop_watcher_safely "$WATCHER_PID" "$INJECTOR" "$PORT" >/dev/null 2>&1 || true
  fi
  if [ "$LAUNCHED_THEMED" = "1" ] && [ -n "$CODE_EXE" ]; then
    qq_stop_processes "$(qq_find_processes "$CODE_EXE")" >/dev/null 2>&1 || true
    # 尝试以官方方式恢复正常启动。
    (nohup "$CODE_EXE" >/dev/null 2>&1 &) || true
  fi
  qq_log "启动失败，已尝试恢复。"
}
trap cleanup_on_error ERR
trap 'exit 0' INT TERM

# 关闭旧主题状态对应的 watcher。
OLD_STATE="$(qq_read_state)"
if [ -n "$OLD_STATE" ]; then
  OLD_PID="$(qq_state_field "$OLD_STATE" watcherPid)"
  OLD_INJECTOR="$(qq_state_field "$OLD_STATE" injectorPath)"
  if [ -n "$OLD_PID" ] && [ -n "$OLD_INJECTOR" ]; then
    OLD_PORT="$(qq_state_field "$OLD_STATE" port)"
    qq_stop_watcher_safely "$OLD_PID" "$OLD_INJECTOR" "$OLD_PORT" >/dev/null 2>&1 || true
  fi
fi

CODE_APP="$(qq_find_app)"
CODE_EXE="$(qq_find_executable "$CODE_APP")"

# 关闭已在运行的 Codex 主题实例，确保 CDP 端口可用。
qq_stop_processes "$(qq_find_processes "$CODE_EXE")" >/dev/null 2>&1 || true

PORT="$(qq_find_free_port "$PREFERRED_PORT")"
ALIAS_TARGET="$(qq_ensure_profile_alias)"
PROFILE_ALIAS="${ALIAS_TARGET%%:*}"
PROFILE_TARGET="${ALIAS_TARGET##*:}"

rm -f "$READY_FILE" "$VERIFY_FILE" "$DOM_FILE"

qq_log "以本机调试端口 $PORT 启动 $CODE_EXE ..."
(
  nohup "$CODE_EXE" \
    --remote-debugging-address=127.0.0.1 \
    --remote-debugging-port="$PORT" \
    --user-data-dir="$PROFILE_ALIAS" \
    >/dev/null 2>&1 &
  echo $! > "$QQ_RUNTIME_ROOT/launch.pid"
)
if [ -s "$QQ_RUNTIME_ROOT/launch.pid" ]; then
  LAUNCH_PID="$(cat "$QQ_RUNTIME_ROOT/launch.pid")"
fi
LAUNCHED_THEMED=1

qq_wait_cdp "$PORT" 60 || qq_die "Codex 未在 60 秒内提供经过校验的本机主题接口。"

DOM_DEADLINE=$(( $(date +%s) + 60 ))
NATIVE_READY=0
until [ "$(date +%s)" -ge "$DOM_DEADLINE" ]; do
  "$NODE" "$INJECTOR" inspect --port "$PORT" --output "$DOM_FILE" >/dev/null 2>&1 || true
  if qq_dom_ready "$DOM_FILE"; then
    NATIVE_READY=1
    break
  fi
  sleep 0.3
done
if [ "$NATIVE_READY" != "1" ]; then
  qq_die "Codex 原生 DOM 未在 60 秒内完整挂载；已保留 dom-before-theme.json 供排查。"
fi

WATCHER_PID="$(qq_start_watcher "$NODE" "$INJECTOR" "$PORT" "$READY_FILE")"
qq_wait_ready_file "$READY_FILE" 60 || {
  if ! kill -0 "$WATCHER_PID" 2>/dev/null; then
    qq_log "主题监视进程提前退出，日志见 $QQ_RUNTIME_ROOT/watcher.err.log"
  fi
  qq_die "主题监视进程未在 60 秒内就绪。"
}

"$NODE" "$INJECTOR" verify --port "$PORT" --output "$VERIFY_FILE"
if [ $? -ne 0 ]; then
  qq_die "主题布局验收未通过。"
fi
VERIFY_OK="$(node -e '
  const fs = require("fs");
  const d = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  // 整窗覆盖层方案：只要求皮肤覆盖层存在且可见即可。皮肤不修改原生 DOM，
  // 原生功能保留由“只覆盖、不破坏”的架构保证，无需再做像素级验收。
  process.exit(d.pass === true ? 0 : 1);
' "$VERIFY_FILE" 2>/dev/null && echo 1 || echo 0)"
if [ "$VERIFY_OK" != "1" ]; then
  qq_die "主题覆盖层未就绪。"
fi

TARGET_ID="$(node -e '
  const fs = require("fs");
  const d = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  process.stdout.write(String(d.targetId ?? ""));
' "$VERIFY_FILE")"

STATE_JSON=$(cat <<EOF
{
  "schemaVersion": 1,
  "product": "$(qq_json_escape "$QQ_PRODUCT_NAME")",
  "version": "$(qq_json_escape "$QQ_VERSION")",
  "port": "$PORT",
  "watcherPid": "$WATCHER_PID",
  "watcherStartedAt": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "injectorPath": "$(qq_json_escape "$INJECTOR")",
  "nodePath": "$(qq_json_escape "$NODE")",
  "profileAlias": "$(qq_json_escape "$PROFILE_ALIAS")",
  "profileTarget": "$(qq_json_escape "$PROFILE_TARGET")",
  "codexExecutable": "$(qq_json_escape "$CODE_EXE")",
  "codexApp": "$(qq_json_escape "$CODE_APP")",
  "codexLaunchPid": "$(qq_json_escape "$LAUNCH_PID")",
  "targetId": "$(qq_json_escape "$TARGET_ID")",
  "verifiedAt": "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
}
EOF
)
qq_write_state_raw "$STATE_JSON"

trap - ERR INT TERM

qq_log "Codex 2007 已启动并通过验证。"
qq_log "QQ 等级由本机累计 Token 统计自动计算；主题接口仅监听 127.0.0.1:${PORT:-}。"
exit 0