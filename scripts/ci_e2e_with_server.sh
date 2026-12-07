#!/usr/bin/env bash
# Boot cgs-server for CI E2E/Playwright runs, fail fast if it crashes before /api/health
# is ready, run the given test command, and dump the server log on any failure.
set -euo pipefail

SERVER_BIN="./target/debug/cgs-server"
BIND="127.0.0.1:8790"
LOG_PATH="/tmp/cgs-server-e2e.log"
RETRIES=40
SLEEP_S="0.5"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --server-bin)
      SERVER_BIN="$2"
      shift 2
      ;;
    --bind)
      BIND="$2"
      shift 2
      ;;
    --log)
      LOG_PATH="$2"
      shift 2
      ;;
    --retries)
      RETRIES="$2"
      shift 2
      ;;
    --sleep)
      SLEEP_S="$2"
      shift 2
      ;;
    --)
      shift
      break
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 2
      ;;
  esac
done

if [ "$#" -eq 0 ]; then
  echo "Usage: ci_e2e_with_server.sh [options] -- <command> [args...]" >&2
  exit 2
fi

SERVER_PID=""
cleanup() {
  local status=$?
  if [ -n "${SERVER_PID}" ]; then
    kill "${SERVER_PID}" 2>/dev/null || true
    wait "${SERVER_PID}" 2>/dev/null || true
  fi
  if [ "${status}" -ne 0 ] && [ -f "${LOG_PATH}" ]; then
    echo "--- ${LOG_PATH} ---" >&2
    cat "${LOG_PATH}" >&2
  fi
  exit "${status}"
}
trap cleanup EXIT

CGS_BIND="${BIND}" \
CGS_UI_DIR="${CGS_UI_DIR:-ui/dist}" \
CGS_PORTALS_DIR="${CGS_PORTALS_DIR:-portals}" \
CGS_SNAPSHOT="${CGS_SNAPSHOT:-demo-cgm}" \
  "${SERVER_BIN}" >"${LOG_PATH}" 2>&1 &
SERVER_PID=$!

READY=0
for _ in $(seq 1 "${RETRIES}"); do
  if curl -fsS "http://${BIND}/api/health" >/dev/null 2>&1; then
    READY=1
    break
  fi
  if ! kill -0 "${SERVER_PID}" 2>/dev/null; then
    echo "::error::cgs-server exited unexpectedly before becoming healthy" >&2
    exit 1
  fi
  sleep "${SLEEP_S}"
done

if [ "${READY}" -ne 1 ]; then
  echo "::error::cgs-server failed /api/health readiness check after ${RETRIES} attempts" >&2
  exit 1
fi

"$@"
