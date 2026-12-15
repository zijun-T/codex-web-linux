#!/usr/bin/env bash
# Local-only launcher for codex-web-linux experiments (branch mobile).
#
# Uses an isolated CODEX_HOME and a dedicated port so it never touches the
# production 8215 service or the real ~/.codex data directory.
#
#   scripts/start-local-dev.sh            # start (idempotent) and print URL
#   scripts/start-local-dev.sh restart    # kill previous local instance, start again
#   scripts/start-local-dev.sh stop       # stop the local instance
#   scripts/start-local-dev.sh status     # show pid / url / last log lines
#
# Overridable: CW_LOCAL_HOME, CW_LOCAL_PORT, CW_LOCAL_HOST, CW_LOCAL_LOG,
#               CW_LOCAL_PIDFILE, CODEX_CLI_PATH, CODEX_WEB_PASSWORD_HASH
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CW_LOCAL_HOME="${CW_LOCAL_HOME:-/tmp/cw-local-codex}"
CW_LOCAL_PORT="${CW_LOCAL_PORT:-18215}"
CW_LOCAL_HOST="${CW_LOCAL_HOST:-127.0.0.1}"
CW_LOCAL_LOG="${CW_LOCAL_LOG:-/tmp/cw-local-server.log}"
CW_LOCAL_PIDFILE="${CW_LOCAL_PIDFILE:-/tmp/cw-local-server.pid}"
CODEX_CLI_PATH="${CODEX_CLI_PATH:-$HOME/.npm-global/bin/codex}"
CODEX_BIN="${CODEX_CLI_PATH}"

cd "$REPO_ROOT"

is_running() {
  [[ -f "$CW_LOCAL_PIDFILE" ]] || return 1
  local pid
  pid="$(cat "$CW_LOCAL_PIDFILE" 2>/dev/null || true)"
  [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null
}

stop_server() {
  if is_running; then
    local pid
    pid="$(cat "$CW_LOCAL_PIDFILE")"
    kill "$pid" 2>/dev/null || true
    for _ in $(seq 1 30); do
      kill -0 "$pid" 2>/dev/null || break
      sleep 0.2
    done
    if kill -0 "$pid" 2>/dev/null; then
      kill -9 "$pid" 2>/dev/null || true
    fi
    echo "stopped pid=$pid"
  else
    echo "not running"
  fi
  rm -f "$CW_LOCAL_PIDFILE"
}

start_server() {
  if is_running; then
    echo "already running pid=$(cat "$CW_LOCAL_PIDFILE") url=http://${CW_LOCAL_HOST}:${CW_LOCAL_PORT}/"
    return 0
  fi

  if [[ ! -d "$CW_LOCAL_HOME" ]]; then
    echo "error: $CW_LOCAL_HOME missing; copy ~/.codex/config.toml, model-catalog.json, cpa.key, .codex-global-state.json there first" >&2
    exit 1
  fi
  if [[ ! -f "$CW_LOCAL_HOME/.codex-global-state.json" ]]; then
    echo "warn: $CW_LOCAL_HOME/.codex-global-state.json missing; first-run onboarding may appear" >&2
  fi
  if [[ ! -x "$CODEX_BIN" ]]; then
    echo "error: codex CLI not executable at $CODEX_BIN (set CODEX_CLI_PATH)" >&2
    exit 1
  fi
  if [[ ! -f "$REPO_ROOT/src/server/main.js" ]]; then
    echo "error: src/server/main.js missing; run: npm ci && npm run build:server && npm run build:browser" >&2
    exit 1
  fi
  if [[ ! -d "$REPO_ROOT/scratch/asar" ]]; then
    echo "error: scratch/asar missing; run: CODEX_WEB_DEB=/tmp/chatgpt.deb ./scripts/prepare" >&2
    exit 1
  fi

  : > "$CW_LOCAL_LOG"
  CODEX_HOME="$CW_LOCAL_HOME" \
  CODEX_CLI_PATH="$CODEX_BIN" \
  nohup node src/server/main.js --host "$CW_LOCAL_HOST" --port "$CW_LOCAL_PORT" \
    >> "$CW_LOCAL_LOG" 2>&1 &
  echo $! > "$CW_LOCAL_PIDFILE"
  echo "starting pid=$(cat "$CW_LOCAL_PIDFILE") url=http://${CW_LOCAL_HOST}:${CW_LOCAL_PORT}/ log=$CW_LOCAL_LOG"

  for _ in $(seq 1 60); do
    if ! kill -0 "$(cat "$CW_LOCAL_PIDFILE")" 2>/dev/null; then
      echo "server exited early; log tail:" >&2
      tail -40 "$CW_LOCAL_LOG" >&2
      rm -f "$CW_LOCAL_PIDFILE"
      exit 1
    fi
    # Any HTTP answer (including 401/302 when password auth is enabled) means
    # Fastify is listening; only connection failures keep us waiting.
    local code
    code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 2 "http://127.0.0.1:${CW_LOCAL_PORT}/" 2>/dev/null || true)"
    if [[ "$code" != "000" && -n "$code" ]]; then
      echo "ready url=http://${CW_LOCAL_HOST}:${CW_LOCAL_PORT}/ (http ${code})"
      return 0
    fi
    sleep 0.5
  done
  echo "warn: server still not answering HTTP after 30s; see $CW_LOCAL_LOG" >&2
  return 1
}

case "${1:-start}" in
  start) start_server ;;
  stop) stop_server ;;
  restart) stop_server; start_server ;;
  status)
    if is_running; then
      echo "running pid=$(cat "$CW_LOCAL_PIDFILE") url=http://${CW_LOCAL_HOST}:${CW_LOCAL_PORT}/"
    else
      echo "not running"
    fi
    echo "--- log tail ($CW_LOCAL_LOG) ---"
    tail -20 "$CW_LOCAL_LOG" 2>/dev/null || true
    ;;
  *) echo "usage: $0 [start|stop|restart|status]" >&2; exit 2 ;;
esac
