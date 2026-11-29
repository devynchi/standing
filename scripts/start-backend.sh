#!/usr/bin/env bash
set -euo pipefail

node packages/standing-indexer/dist/cli.js &
INDEXER_PID=$!

node packages/standing-api/dist/server.js &
API_PID=$!

shutdown() {
  kill -TERM "$API_PID" "$INDEXER_PID" 2>/dev/null || true
  wait "$API_PID" 2>/dev/null || true
  wait "$INDEXER_PID" 2>/dev/null || true
  exit 0
}

trap shutdown SIGTERM SIGINT

wait -n "$API_PID" "$INDEXER_PID"
STATUS=$?
shutdown
exit "$STATUS"
