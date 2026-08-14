#!/usr/bin/env bash
#
# Codex 2007 - macOS 公共逻辑（镜像 windows/Common.ps1）
#
# 提供路径包含法校验、应用发现、进程身份、空闲端口、CDP 端点校验、
# 状态原子读写和 Profile 符号链接等安全函数。只被 macos/*.sh 内部 source。

set -euo pipefail

QQ_PRODUCT_NAME="Codex 2007"
QQ_VERSION="1.3.0"

# 状态根与运行时目录。可通过环境变量覆盖便于测试。
QQ_STATE_ROOT="${CODEX_2007_STATE_ROOT:-$HOME/Library/Application Support/Codex2007}"
QQ_RUNTIME_ROOT="$QQ_STATE_ROOT/runtime"
QQ_STATE_PATH="$QQ_RUNTIME_ROOT/state.json"

# 候选应用包（按优先级）。
QQ_APP_CANDIDATES=(
  "/Applications/Codex.app"
  "/Applications/ChatGPT.app"
  "$HOME/Applications/Codex.app"
  "$HOME/Applications/ChatGPT.app"
)

# 候选可执行名。
QQ_EXEC_CANDIDATES=("Codex" "ChatGPT")

QQ_MAIN_URL="${CODEX_2007_MAIN_URL:-app://-/index.html}"

# ---------------------------------------------------------------------------
# 基础工具
# ---------------------------------------------------------------------------

qq_die() {
  echo "$QQ_PRODUCT_NAME: $*" >&2
  exit 1
}

qq_log() {
  echo "$QQ_PRODUCT_NAME: $*"
}

# 解析为绝对路径（解析符号链接，保留目录的真实路径）。
qq_abs_path() {
  local p="$1"
  if [ -d "$p" ]; then
    (cd -- "$p" && pwd -P) || printf '%s/n' "$p"
  else
    local dir base
    dir="$(dirname -- "$p")"
    base="$(basename -- "$p")"
    if [ -d "$dir" ]; then
      printf '%s/%s\n' "$(cd -- "$dir" && pwd -P)" "$base"
    else
      printf '%s\n' "$p"
    fi
  fi
}

# 路径包含关系：$1 是否位于 $2 之下（含允许 $2 自身）。
qq_child_path() {
  local candidate parent
  candidate="$(qq_abs_path "$1")"
  parent="$(qq_abs_path "$2")"
  case "$candidate" in
    "$parent"/*|"$parent") return 0 ;;
    *) return 1 ;;
  esac
}

# 路径是否相等（按真实路径比较）。
qq_same_path() {
  local a b
  a="$(qq_abs_path "$1")"
  b="$(qq_abs_path "$2")"
  [ "$a" = "$b" ]
}

# JSON 字符串转义（用于拼接状态文件）。
qq_json_escape() {
  printf '%s' "$1" | awk '{ gsub(/[\\"]/, "\\\\&"); printf "%s", $0 }'
  printf '\n'
}

# ---------------------------------------------------------------------------
# 应用发现
# ---------------------------------------------------------------------------

# 返回 Codex .app 包路径。
qq_find_app() {
  local app="" candidate found
  if [ -n "${CODEX_APP_PATH:-}" ]; then
    [ -d "$CODEX_APP_PATH" ] || qq_die "CODEX_APP_PATH 指向的应用包不存在: $CODEX_APP_PATH"
    app="$CODEX_APP_PATH"
  else
    for candidate in "${QQ_APP_CANDIDATES[@]}"; do
      if [ -d "$candidate" ]; then
        app="$candidate"
        break
      fi
    done
    if [ -z "$app" ] && command -v mdfind >/dev/null 2>&1; then
      found="$(mdfind -onlyin /Applications -name 'Codex.app' 2>/dev/null | head -n 1 || true)"
      if [ -n "$found" ] && [ -d "$found" ]; then
        app="$found"
      fi
    fi
  fi
  [ -n "$app" ] || qq_die "未检测到官方 Codex macOS 应用。请安装后重试，或用 CODEX_APP_PATH 指定 .app 路径。"
  printf '%s\n' "$app"
}

# 返回 app 内部可执行文件路径。
qq_find_executable() {
  local app="$1" name candidate
  if [ -n "${CODEX_EXECUTABLE:-}" ]; then
    [ -x "$CODEX_EXECUTABLE" ] || qq_die "CODEX_EXECUTABLE 不可执行: $CODEX_EXECUTABLE"
    printf '%s\n' "$CODEX_EXECUTABLE"
    return 0
  fi
  for name in "${QQ_EXEC_CANDIDATES[@]}"; do
    candidate="$app/Contents/MacOS/$name"
    if [ -x "$candidate" ]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  qq_die "未在 $app 中找到可执行的 Codex 程序。"
}

# 返回 node 路径。
qq_get_node() {
  local node
  node="$(command -v node 2>/dev/null || true)"
  [ -n "$node" ] || qq_die "未找到 node。macOS 版本需要 Node.js 22+。"
  printf '%s\n' "$node"
}

# ---------------------------------------------------------------------------
# 进程与端口
# ---------------------------------------------------------------------------

# 判断给定的可执行文件是否有进程在运行，返回其 PID 列表（每行一个）。
qq_find_processes() {
  local executable="$1" pid
  if [ ! -x "$executable" ]; then
    return 0
  fi
  pgrep -f -- "$executable" 2>/dev/null | while read -r pid; do
    # 排除当前进程自身（脚本可能通过 node 调用）。
    if [ "$pid" != "$$" ]; then
      printf '%s\n' "$pid"
    fi
  done
}

# 停止进程列表（先温和，再强制）。
qq_stop_processes() {
  local pids="$*"
  [ -n "$pids" ] || return 0
  local pid
  for pid in $pids; do
    kill "$pid" 2>/dev/null || true
  done
  sleep 1
  for pid in $pids; do
    if kill -0 "$pid" 2>/dev/null; then
      kill -9 "$pid" 2>/dev/null || true
    fi
  done
}

# 选择仅绑定本机的空闲端口。
qq_find_free_port() {
  local preferred="${1:-9349}" port
  if ! echo "$preferred" | grep -Eq '^[0-9]+$'; then
    qq_die "首选端口必须是整数。"
  fi
  if [ "$preferred" -lt 1024 ] || [ "$preferred" -gt 65535 ]; then
    qq_die "首选端口必须在 1024-65535 之间。"
  fi
  for port in $(seq "$preferred" $((preferred + 20)) 2>/dev/null); do
    if ! lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
      printf '%s\n' "$port"
      return 0
    fi
  done
  qq_die "未找到可用的本机回环端口（$preferred-$((preferred + 20))）。"
}

# 等待 127.0.0.1 上的 CDP 端点出现一个 page 目标。
qq_wait_cdp() {
  local port="$1"
  local timeout="${2:-60}"
  local deadline body
  deadline=$(( $(date +%s) + timeout ))
  until [ "$(date +%s)" -ge "$deadline" ]; do
    body="$(curl -s --max-time 2 "http://127.0.0.1:$port/json/list" 2>/dev/null || true)"
    if printf '%s' "$body" | grep -Eq '"type"[[:space:]]*:[[:space:]]*"page"'; then
      return 0
    fi
    sleep 0.4
  done
  return 1
}

# 检查注入器 inspect 输出中的原生 DOM 是否完整挂载。
qq_dom_ready() {
  local file="$1"
  [ -s "$file" ] || return 1
  node -e '
    const fs = require("fs");
    let d;
    try { d = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); }
    catch { process.exit(1); }
    const s = d.selectors || {};
    // 空首页（无对话）没有 main.main-surface 与输入框，但仍有 #root 与左侧栏。
    // 只要求根与侧栏存在即可进入皮肤流程，主会话区由运行时按需容错。
    const ok = (s.root >= 1 && s.leftPanel >= 1);
    process.exit(ok ? 0 : 1);
  ' "$file"
}

# ---------------------------------------------------------------------------
# Profile 符号链接（对应 Windows 的 Junction）
# ---------------------------------------------------------------------------

# 返回 Codex 用户数据目标目录。
qq_profile_target() {
  if [ -n "${CODEX_2007_USER_DATA_DIR:-}" ]; then
    printf '%s\n' "$CODEX_2007_USER_DATA_DIR"
    return 0
  fi
  printf '%s\n' "$HOME/Library/Application Support/Codex"
}

# 确保 Profile 符号链接存在且指向目标；返回 alias 与 target（以冒号分隔）。
qq_ensure_profile_alias() {
  mkdir -p "$QQ_RUNTIME_ROOT"
  local target alias
  target="$(qq_profile_target)"
  alias="$QQ_RUNTIME_ROOT/CodexProfileAlias"
  mkdir -p "$target"
  if [ -L "$alias" ]; then
    local link_target
    link_target="$(readlink "$alias" 2>/dev/null || true)"
    if [ "$(qq_abs_path "$link_target")" != "$(qq_abs_path "$target")" ]; then
      qq_die "现有 CodexProfileAlias 不是指向 Codex 用户数据目录的安全符号链接，已停止。"
    fi
  else
    if [ -e "$alias" ]; then
      qq_die "CodexProfileAlias 已存在但不是符号链接，已停止。"
    fi
    ln -s "$(qq_abs_path "$target")" "$alias"
  fi
  printf '%s:%s\n' "$(qq_abs_path "$alias")" "$(qq_abs_path "$target")"
}

# 安全移除 Profile 符号链接。
qq_remove_profile_alias() {
  local alias="$1"
  local expected="$2"
  if [ ! -L "$alias" ]; then
    return 0
  fi
  if ! qq_child_path "$alias" "$QQ_STATE_ROOT"; then
    qq_die "ProfileAlias 不在主题运行目录内，未移除。"
  fi
  local link_target
  link_target="$(readlink "$alias" 2>/dev/null || true)"
  if [ "$(qq_abs_path "$link_target")" != "$(qq_abs_path "$expected")" ]; then
    qq_die "ProfileAlias 链接目标不匹配，未移除。"
  fi
  rm -f "$alias"
}

# ---------------------------------------------------------------------------
# 状态读写
# ---------------------------------------------------------------------------

qq_write_state_raw() {
  mkdir -p "$QQ_RUNTIME_ROOT"
  local tmp
  tmp="$QQ_RUNTIME_ROOT/state-$(date +%s)-$$.tmp"
  printf '%s\n' "$1" >"$tmp"
  mv -f "$tmp" "$QQ_STATE_PATH"
}

qq_read_state() {
  if [ -s "$QQ_STATE_PATH" ]; then
    cat "$QQ_STATE_PATH"
  fi
}

# 从 JSON 读取字段（node 解析，避免 sed 解析引号；字段名作为 argv[2]）。
qq_state_field() {
  local json="$1"
  local key="$2"
  node -e '
    const json = process.argv[1];
    const key = process.argv[2];
    let d;
    try { d = JSON.parse(json); } catch { process.exit(1); }
    process.stdout.write(String(d[key] ?? ""));
  ' "$json" "$key"
}

# ---------------------------------------------------------------------------
# watcher
# ---------------------------------------------------------------------------

# 启动注入守护进程（watch 模式），返回 PID。
qq_start_watcher() {
  local node="$1"
  local injector="$2"
  local port="$3"
  local ready_file="$4"
  local out="$QQ_RUNTIME_ROOT/watcher.out.log"
  local err="$QQ_RUNTIME_ROOT/watcher.err.log"
  : >"$out"
  : >"$err"
  nohup "$node" "$injector" watch --port "$port" --enable --ready-file "$ready_file" \
    >>"$out" 2>>"$err" &
  printf '%s\n' "$!"
}

# 等待 watcher ready 文件出现。
qq_wait_ready_file() {
  local ready_file="$1"
  local timeout="${2:-60}"
  local deadline
  deadline=$(( $(date +%s) + timeout ))
  until [ "$(date +%s)" -ge "$deadline" ]; do
    [ -s "$ready_file" ] && return 0
    sleep 0.3
  done
  return 1
}

# 安全停止 watcher：校验命令行列出的注入器与端口后再 kill。
qq_stop_watcher_safely() {
  local pid="$1"
  local expected_injector="$2"
  local port="$3"
  [ -n "$pid" ] || return 0
  if ! kill -0 "$pid" 2>/dev/null; then
    return 0
  fi
  local cmdline
  cmdline="$(ps -o command= -p "$pid" 2>/dev/null || true)"
  case "$cmdline" in
    *"$expected_injector"*) : ;;
    *) qq_die "watcher 进程身份校验失败，未停止。" ;;
  esac
  case "$cmdline" in
    *"--port $port "*|*"--port $port") : ;;
    *) qq_die "watcher 端口校验失败，未停止。" ;;
  esac
  kill "$pid" 2>/dev/null || true
}