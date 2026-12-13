#!/bin/sh
# Starts the WhatsApp gateway (kept running) and the CRM in one container.
set -e
PORT="${PORT:-3000}"
export WA_GATEWAY_HOST=127.0.0.1
export WA_GATEWAY_PORT="${WA_GATEWAY_PORT:-3100}"
export WA_GATEWAY_URL="http://127.0.0.1:${WA_GATEWAY_PORT}"
export WA_GATEWAY_AUTH_STORE=supabase
export CRM_WEBHOOK_URL="http://127.0.0.1:${PORT}/api/wa-web/webhook"
export RUN_CRM_CRON=1
if [ -n "$RENDER_EXTERNAL_URL" ]; then
  export KEEP_AWAKE_URL="${RENDER_EXTERNAL_URL}/api/health"
fi

if [ -n "$WA_GATEWAY_SECRET" ]; then
  (
    cd "${APP_DIR:-/app}/wa-gateway"
    while true; do
      node --max-old-space-size=192 src/server.ts || true
      echo "[render-start] gateway stopped; restarting in 5 s"
      sleep 5
    done
  ) &
else
  echo "[render-start] WA_GATEWAY_SECRET not set: linked numbers are off"
fi

exec node --max-old-space-size=256 server.js
