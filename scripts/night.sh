#!/usr/bin/env bash
# Keeps the night going: runs it again 60 seconds after a crash. It stops when the run finishes (0) or needs a
# human (78). Five exits in a row, each within 2 minutes of its start, mean a permanent error, so it then stops
# with 78 too. It logs only its own events, never the output or environment of the run.
set -u

cd "$(dirname "${BASH_SOURCE[0]}")/.." || exit 1
mkdir -p runs
readonly NEEDS_HUMAN=78
readonly QUICK_SECONDS=120
readonly MAX_QUICK_EXITS=5
child=""
quick=0

log() {
  printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" >>runs/supervisor.log
}

stop() {
  log "asked to stop"
  if [[ -n "$child" ]]; then
    kill -TERM "$child" 2>/dev/null
    wait "$child"
  fi
  exit 130
}
trap stop INT TERM

while true; do
  log "starting the night"
  started=$(date +%s)
  node dist/cli.js night &
  child=$!
  wait "$child"
  code=$?
  child=""
  if [[ "$code" -eq 0 ]]; then
    log "the night finished"
    exit 0
  fi
  if [[ "$code" -eq "$NEEDS_HUMAN" ]]; then
    log "the night needs a human (exit $code), not starting again"
    exit "$code"
  fi
  if (($(date +%s) - started <= QUICK_SECONDS)); then
    quick=$((quick + 1))
  else
    quick=0
  fi
  if ((quick >= MAX_QUICK_EXITS)); then
    log "$quick exits in a row within $QUICK_SECONDS seconds of the start, the last with $code: not starting again"
    exit "$NEEDS_HUMAN"
  fi
  log "the night ended with exit $code, starting again in 60 seconds"
  sleep 60 &
  child=$!
  wait "$child"
  child=""
done
