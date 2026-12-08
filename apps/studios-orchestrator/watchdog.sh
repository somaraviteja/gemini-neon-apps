#!/usr/bin/env bash
# Resilient continuous loop daemon for the Antigravity Studios Autonomous Orchestrator.
#
# Usage:
#   ./watchdog.sh --once                         # Run one cycle and exit
#   ./watchdog.sh --interval 1800                # Foreground loop every 30 min
#   ./watchdog.sh --daemon --interval 1800       # Detached background loop
#   ./watchdog.sh --interval 300 --max-runs 10   # Bounded foreground loop
#   ./watchdog.sh --status                       # Inspect daemon PID & log tail
#   ./watchdog.sh --stop                         # Gracefully stop background daemon

set -euo pipefail

export PATH="/opt/nvm/current/bin:/opt/pyenv/shims:/usr/local/bin:/usr/bin:/bin:${PATH:-}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCHEDULER_JS="${SCRIPT_DIR}/scheduler.mjs"
STATE_FILE="${SCRIPT_DIR}/scheduler_state.json"
LOG_DIR="${SCRIPT_DIR}/logs"
LOG_FILE="${LOG_DIR}/scheduler.log"
PID_FILE="${LOG_DIR}/watchdog.pid"

INTERVAL_SEC=1800
MAX_RUNS=0
DAEMON_MODE=0
ACTION="run"
EXTRA_ARGS=()

mkdir -p "${LOG_DIR}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --once)
      MAX_RUNS=1
      shift
      ;;
    --interval)
      INTERVAL_SEC="${2:?Missing value for --interval}"
      shift 2
      ;;
    --max-runs)
      MAX_RUNS="${2:?Missing value for --max-runs}"
      shift 2
      ;;
    --daemon)
      DAEMON_MODE=1
      shift
      ;;
    --status)
      ACTION="status"
      shift
      ;;
    --stop)
      ACTION="stop"
      shift
      ;;
    --help|-h)
      sed -n '2,10p' "$0"
      exit 0
      ;;
    *)
      EXTRA_ARGS+=("$1")
      shift
      ;;
  esac
done

log_line() {
  local msg="$1"
  local ts
  ts="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
  echo "[${ts}] [watchdog] ${msg}" | tee -a "${LOG_FILE}"
}

rotate_log_if_large() {
  if [[ -f "${LOG_FILE}" ]]; then
    local size_bytes
    size_bytes="$(stat -c%s "${LOG_FILE}" 2>/dev/null || echo 0)"
    if [[ "${size_bytes}" -gt 5242880 ]]; then
      mv -f "${LOG_FILE}" "${LOG_FILE}.1"
      : > "${LOG_FILE}"
    fi
  fi
}

if [[ "${ACTION}" == "status" ]]; then
  if [[ -f "${PID_FILE}" ]]; then
    WPID="$(cat "${PID_FILE}")"
    if kill -0 "${WPID}" 2>/dev/null; then
      echo "watchdog RUNNING (PID=${WPID}, log=${LOG_FILE})"
      tail -n 10 "${LOG_FILE}" 2>/dev/null || true
      exit 0
    else
      echo "watchdog STOPPED (stale PID file: ${WPID})"
      exit 1
    fi
  else
    echo "watchdog STOPPED (no PID file)"
    exit 1
  fi
fi

if [[ "${ACTION}" == "stop" ]]; then
  if [[ -f "${PID_FILE}" ]]; then
    WPID="$(cat "${PID_FILE}")"
    if kill -0 "${WPID}" 2>/dev/null; then
      kill -TERM "${WPID}" 2>/dev/null || true
      sleep 1
      if kill -0 "${WPID}" 2>/dev/null; then
        kill -KILL "${WPID}" 2>/dev/null || true
      fi
      echo "Stopped watchdog (PID=${WPID})."
    else
      echo "Watchdog PID ${WPID} was not running."
    fi
    rm -f "${PID_FILE}"
  else
    echo "No watchdog PID file found."
  fi
  exit 0
fi

if [[ "${DAEMON_MODE}" -eq 1 ]]; then
  if [[ -f "${PID_FILE}" ]]; then
    OLD_PID="$(cat "${PID_FILE}")"
    if kill -0 "${OLD_PID}" 2>/dev/null; then
      echo "watchdog already running (PID=${OLD_PID}). Stop it first with --stop."
      exit 0
    fi
  fi
  nohup "$0" --interval "${INTERVAL_SEC}" --max-runs "${MAX_RUNS}" "${EXTRA_ARGS[@]}" >> "${LOG_FILE}" 2>&1 </dev/null &
  NEW_PID=$!
  echo "${NEW_PID}" > "${PID_FILE}"
  echo "Started watchdog daemon (PID=${NEW_PID}, interval=${INTERVAL_SEC}s, log=${LOG_FILE})"
  exit 0
fi

STOP_REQUESTED=0
trap 'STOP_REQUESTED=1; log_line "Received shutdown signal; exiting cleanly."; rm -f "${PID_FILE}"; exit 0' SIGINT SIGTERM

echo "$$" > "${PID_FILE}"
log_line "Watchdog started (PID=$$, interval=${INTERVAL_SEC}s, max_runs=${MAX_RUNS})"

RUN_COUNT=0
while [[ "${STOP_REQUESTED}" -eq 0 ]]; do
  rotate_log_if_large
  RUN_COUNT=$((RUN_COUNT + 1))
  log_line "Triggering scheduler cycle #${RUN_COUNT}"

  set +e
  node "${SCHEDULER_JS}" --once "${EXTRA_ARGS[@]}" >> "${LOG_FILE}" 2>&1
  EXIT_CODE=$?
  set -e

  log_line "Scheduler cycle #${RUN_COUNT} completed (exit=${EXIT_CODE})"

  if [[ "${MAX_RUNS}" -gt 0 && "${RUN_COUNT}" -ge "${MAX_RUNS}" ]]; then
    log_line "Reached max runs (${MAX_RUNS}); stopping watchdog."
    break
  fi

  # Compute sleep interval, honoring scheduler_state.json cooldown if longer than default interval
  SLEEP_SEC="${INTERVAL_SEC}"
  if [[ -f "${STATE_FILE}" ]]; then
    COOLDOWN_SEC="$(node -e '
      const fs = require("fs");
      try {
        const s = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
        if (s.backoff && s.backoff.cooldownUntilIso) {
          const rem = Math.ceil((Date.parse(s.backoff.cooldownUntilIso) - Date.now()) / 1000);
          if (Number.isFinite(rem) && rem > 0) console.log(Math.min(rem, 18000));
        }
      } catch {}
    ' "${STATE_FILE}" 2>/dev/null || true)"
    if [[ -n "${COOLDOWN_SEC}" && "${COOLDOWN_SEC}" -gt "${SLEEP_SEC}" ]]; then
      log_line "State machine requests cooldown (${COOLDOWN_SEC}s); extending sleep."
      SLEEP_SEC="${COOLDOWN_SEC}"
    fi
  fi

  log_line "Sleeping ${SLEEP_SEC}s until next cycle."
  sleep "${SLEEP_SEC}" &
  SLEEP_PID=$!
  wait "${SLEEP_PID}" || true
done

rm -f "${PID_FILE}"
log_line "Watchdog exited cleanly."
