#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CF_DIR="$ROOT_DIR/deploy/cloudflare"
WRANGLER_TOML="$CF_DIR/wrangler.toml"

SKIP_MIGRATE=0
LOCAL_DEV=0
DRY_RUN=0

usage() {
  cat <<'EOF'
Usage: scripts/deploy-relay-cf.sh [options]

Applies Cloudflare D1 migrations and deploys TokenFly Relay Worker + RelayHubDO.

Options:
  --skip-migrate  Skip `wrangler d1 migrations apply`
  --local         Apply migrations locally and start `wrangler dev` instead of deploying
  --dry-run       Validate config and print commands without executing
  -h, --help      Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --skip-migrate) SKIP_MIGRATE=1 ;;
    --local) LOCAL_DEV=1 ;;
    --dry-run) DRY_RUN=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage; exit 1 ;;
  esac
  shift
done

if [[ ! -f "$WRANGLER_TOML" ]]; then
  echo "Error: $WRANGLER_TOML not found." >&2
  exit 1
fi

if command -v wrangler >/dev/null 2>&1; then
  WRANGLER=(wrangler)
else
  WRANGLER=(npx --yes wrangler)
fi

if [[ "$LOCAL_DEV" -eq 0 ]] && grep -q 'REPLACE_WITH_YOUR_D1_DATABASE_ID' "$WRANGLER_TOML"; then
  echo "Error: Please replace REPLACE_WITH_YOUR_D1_DATABASE_ID in deploy/cloudflare/wrangler.toml first." >&2
  echo "Run: cd deploy/cloudflare && wrangler d1 create tokenfly-relay" >&2
  exit 1
fi

cd "$CF_DIR"

if [[ "$LOCAL_DEV" -eq 1 ]]; then
  if [[ "$DRY_RUN" -eq 1 ]]; then
    echo "[dry-run] ${WRANGLER[*]} d1 migrations apply tokenfly-relay --local"
    echo "[dry-run] ${WRANGLER[*]} dev"
    exit 0
  fi
  if [[ "$SKIP_MIGRATE" -eq 0 ]]; then
    echo "==> Applying local D1 migrations"
    "${WRANGLER[@]}" d1 migrations apply tokenfly-relay --local
  fi
  echo "==> Starting local Wrangler dev server"
  exec "${WRANGLER[@]}" dev
fi

if [[ "$DRY_RUN" -eq 1 ]]; then
  [[ "$SKIP_MIGRATE" -eq 0 ]] && echo "[dry-run] ${WRANGLER[*]} d1 migrations apply tokenfly-relay --remote"
  echo "[dry-run] ${WRANGLER[*]} deploy"
  exit 0
fi

if [[ "$SKIP_MIGRATE" -eq 0 ]]; then
  echo "==> Applying remote D1 migrations"
  "${WRANGLER[@]}" d1 migrations apply tokenfly-relay --remote
fi

echo "==> Deploying Cloudflare Worker & RelayHubDO"
"${WRANGLER[@]}" deploy

echo "Cloudflare relay deployment complete."
echo "Reminder: ensure TOKENFLY_RELAY_ADMIN_TOKEN (64 hex chars) and optionally TOKENFLY_RELAY_ADMIN_PASSWORD are set via 'wrangler secret put'."
