#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEPLOY_DIR="$ROOT_DIR/deploy"

BUILD_ONLY=0
NO_DEPS=0
DRY_RUN=0
SKIP_HEALTH=0

usage() {
  cat <<'EOF'
Usage: scripts/deploy-relay-vps.sh [options]

Validates deploy/.env and deploys TokenFly Relay on VPS via Docker Compose.

Options:
  --build-only   Only build the relay Docker image without starting containers
  --no-deps      Upgrade only the relay service (--no-deps relay)
  --skip-health  Skip the post-deploy HTTPS /healthz probe
  --dry-run      Print commands and validate compose config without deploying
  -h, --help     Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --build-only) BUILD_ONLY=1 ;;
    --no-deps) NO_DEPS=1 ;;
    --skip-health) SKIP_HEALTH=1 ;;
    --dry-run) DRY_RUN=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage; exit 1 ;;
  esac
  shift
done

if ! command -v docker >/dev/null 2>&1; then
  echo "Error: docker CLI is required." >&2
  exit 1
fi

if [[ ! -f "$DEPLOY_DIR/.env" ]]; then
  echo "Error: $DEPLOY_DIR/.env not found." >&2
  echo "Copy deploy/.env.example to deploy/.env and fill in TOKENFLY_DOMAIN, TOKENFLY_RELAY_ADMIN_TOKEN, and TOKENFLY_RELAY_ADMIN_PASSWORD first." >&2
  exit 1
fi

cd "$DEPLOY_DIR"

echo "==> Validating docker compose configuration"
docker compose config -q

if [[ "$BUILD_ONLY" -eq 1 ]]; then
  if [[ "$DRY_RUN" -eq 1 ]]; then
    echo "[dry-run] docker compose build relay"
    exit 0
  fi
  echo "==> Building relay Docker image"
  docker compose build relay
  exit 0
fi

UP_ARGS=(up -d --build)
if [[ "$NO_DEPS" -eq 1 ]]; then
  UP_ARGS+=(--no-deps relay)
fi

if [[ "$DRY_RUN" -eq 1 ]]; then
  echo "[dry-run] docker compose ${UP_ARGS[*]}"
  exit 0
fi

echo "==> Deploying via docker compose ${UP_ARGS[*]}"
docker compose "${UP_ARGS[@]}"
docker compose ps

if [[ "$SKIP_HEALTH" -eq 0 ]]; then
  DOMAIN="$(grep -E '^TOKENFLY_DOMAIN=' "$DEPLOY_DIR/.env" | tail -n 1 | cut -d'=' -f2- | tr -d '"' | tr -d "'")"
  if [[ -n "$DOMAIN" ]]; then
    echo "==> Probing https://${DOMAIN}/healthz"
    curl --fail --show-error --silent --max-time 10 "https://${DOMAIN}/healthz"
    printf '\n'
  fi
fi

echo "VPS relay deployment complete."
