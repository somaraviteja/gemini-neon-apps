#!/usr/bin/env bash
# Installs or uninstalls an idempotent crontab entry for the Antigravity Studios
# Autonomous Orchestrator when local cron is available, and falls back gracefully
# with exact watchdog.sh instructions on minimal containers without cron.
#
# Usage:
#   ./install_cron.sh                        # Install every 30 minutes
#   ./install_cron.sh --interval-minutes 15  # Install every 15 minutes
#   ./install_cron.sh --dry-run              # Print cron entry without installing
#   ./install_cron.sh --status               # Show current installed cron entry
#   ./install_cron.sh --uninstall            # Remove orchestrator cron entry

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCHEDULER_JS="${SCRIPT_DIR}/scheduler.mjs"
LOG_DIR="${SCRIPT_DIR}/logs"
LOG_FILE="${LOG_DIR}/scheduler.log"
MARKER="# ANTIGRAVITY_STUDIOS_ORCHESTRATOR"

INTERVAL_MIN=30
ACTION="install"
DRY_RUN=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --interval-minutes)
      INTERVAL_MIN="${2:?Missing value for --interval-minutes}"
      shift 2
      ;;
    --uninstall)
      ACTION="uninstall"
      shift
      ;;
    --status)
      ACTION="status"
      shift
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --help|-h)
      sed -n '2,12p' "$0"
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 2
      ;;
  esac
done

mkdir -p "${LOG_DIR}"

if ! [[ "${INTERVAL_MIN}" =~ ^[0-9]+$ ]] || [[ "${INTERVAL_MIN}" -lt 1 ]] || [[ "${INTERVAL_MIN}" -gt 59 ]]; then
  echo "ERROR: --interval-minutes must be an integer between 1 and 59." >&2
  exit 2
fi

CRON_SCHEDULE="*/${INTERVAL_MIN} * * * *"
CRON_PATH="PATH=/opt/nvm/current/bin:/opt/pyenv/shims:/usr/local/bin:/usr/bin:/bin"
CRON_LINE="${CRON_SCHEDULE} ${CRON_PATH} node ${SCHEDULER_JS} --once >> ${LOG_FILE} 2>&1 ${MARKER}"

if [[ "${DRY_RUN}" -eq 1 ]]; then
  echo "[install_cron] Dry run — cron entry:"
  echo "${CRON_LINE}"
  exit 0
fi

if ! command -v crontab >/dev/null 2>&1; then
  echo "[install_cron] Local 'crontab' binary is not installed in this sandboxed VM."
  echo "[install_cron] Generated cron line for reference:"
  echo "  ${CRON_LINE}"
  echo ""
  echo "[install_cron] Use the built-in background watchdog daemon instead:"
  echo "  ${SCRIPT_DIR}/watchdog.sh --daemon --interval $((INTERVAL_MIN * 60))"
  echo "  ${SCRIPT_DIR}/watchdog.sh --status"
  exit 0
fi

EXISTING="$(crontab -l 2>/dev/null || true)"

if [[ "${ACTION}" == "status" ]]; then
  if grep -F "${MARKER}" <<< "${EXISTING}" >/dev/null 2>&1; then
    echo "[install_cron] INSTALLED:"
    grep -F "${MARKER}" <<< "${EXISTING}"
    exit 0
  else
    echo "[install_cron] NOT INSTALLED"
    exit 1
  fi
fi

FILTERED="$(grep -Fv "${MARKER}" <<< "${EXISTING}" || true)"

if [[ "${ACTION}" == "uninstall" ]]; then
  if [[ -n "${FILTERED}" ]]; then
    printf "%s\n" "${FILTERED}" | crontab -
  else
    crontab -r 2>/dev/null || true
  fi
  echo "[install_cron] Removed orchestrator crontab entry."
  exit 0
fi

# Install (idempotent replace)
if [[ -n "${FILTERED}" ]]; then
  printf "%s\n%s\n" "${FILTERED}" "${CRON_LINE}" | crontab -
else
  printf "%s\n" "${CRON_LINE}" | crontab -
fi

echo "[install_cron] Installed crontab entry (every ${INTERVAL_MIN} minutes):"
echo "  ${CRON_LINE}"
