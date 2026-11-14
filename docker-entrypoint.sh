#!/bin/sh
set -eu

UPLOAD_DIR="${UPLOAD_DIR:-/app/data/private-uploads}"
if [ -z "${DATABASE_URL:-}" ] && { [ -z "${PGHOST:-}" ] || [ -z "${PGDATABASE:-}" ] || [ -z "${PGUSER:-}" ] || [ -z "${PGPASSWORD:-}" ]; }; then
    echo "[startup] Database configuration is missing. Sync the Render Blueprint or set DATABASE_URL." >&2
    exit 1
fi
if [ -z "${JWT_SECRET:-}" ]; then
    echo "[startup] JWT_SECRET is missing. Sync the Render Blueprint or set a private secret of at least 32 bytes." >&2
    exit 1
fi
jwt_secret_bytes=$(printf '%s' "$JWT_SECRET" | wc -c | tr -d '[:space:]')
if [ "$jwt_secret_bytes" -lt 32 ]; then
    echo "[startup] JWT_SECRET is too short; configure a random value of at least 32 bytes." >&2
    exit 1
fi
case "$JWT_SECRET" in
    replace-with-*|change-this-secret*|your-*|your_*|your\ *)
        echo "[startup] JWT_SECRET is a placeholder. Set a private random secret in Render." >&2
        exit 1
        ;;
esac
if [ "${NODE_ENV:-development}" = "production" ] && [ "$JWT_SECRET" = "civic-demo-only-public-signing-key-not-for-production-2026" ]; then
    echo "[startup] Production cannot use the public demo JWT_SECRET. Set a private random secret." >&2
    exit 1
fi
echo "[startup] Preparing evidence storage at $UPLOAD_DIR"
mkdir -p "$UPLOAD_DIR"
chown node:node "$UPLOAD_DIR"

run_step() {
    label="$1"
    shift
    echo "[startup] $label"
    if "$@"; then
        echo "[startup] $label completed"
    else
        code=$?
        echo "[startup] $label failed with exit status $code" >&2
        return "$code"
    fi
}

run_step "Database migrations" su-exec node npm run db:migrate
if [ "${ENABLE_DEMO_ACCOUNTS:-false}" = "true" ] || { [ "${NODE_ENV:-development}" = "production" ] && [ "${ENABLE_DEMO_DEPARTMENT_ACCOUNTS:-false}" = "true" ]; }; then
    run_step "Demo account seeding" su-exec node npm run db:seed-demo-accounts
fi
if [ "${ENABLE_DEMO_REPORTS:-false}" = "true" ]; then run_step "Demo report seeding" su-exec node npm run db:seed-demo-reports; fi
echo "[startup] Starting CivicTrack on port ${PORT:-10000}"
exec su-exec node npm start
