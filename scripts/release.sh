#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

TARGET="all"
SKIP_TESTS=0
DRY_RUN=0
OUT_DIR="$ROOT_DIR/dist-release"

usage() {
  cat <<'EOF'
Usage: scripts/release.sh [options]

Builds, packages, and collects TokenFly release artifacts with SHA256SUMS.txt.

Options:
  --target <name>   One of: mac, android, relay-docker, relay-cf, all (default: all)
                    Note: 'all' packages mac (on macOS), android (if gradlew present), and relay-docker (if docker present).
  --out-dir <path>  Output directory for collected release artifacts (default: ./dist-release)
  --skip-tests      Skip pre-release verification (`scripts/verify.sh`)
  --dry-run         Print planned release steps without building
  -h, --help        Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --target)
      TARGET="${2:-}"
      shift
      ;;
    --out-dir)
      OUT_DIR="${2:-}"
      shift
      ;;
    --skip-tests) SKIP_TESTS=1 ;;
    --dry-run) DRY_RUN=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage; exit 1 ;;
  esac
  shift
done

case "$TARGET" in
  mac|android|relay-docker|relay-cf|all) ;;
  *) echo "Invalid --target: $TARGET" >&2; usage; exit 1 ;;
esac

run() {
  if [[ "$DRY_RUN" -eq 1 ]]; then
    printf '[dry-run] %s\n' "$*"
  else
    "$@"
  fi
}

VERSION="$(node -p "require('./package.json').version" 2>/dev/null || echo '0.0.0')"
echo "==> TokenFly Release Pipeline (version=${VERSION}, target=${TARGET})"

if [[ "$SKIP_TESTS" -eq 0 ]]; then
  echo "==> Running verification checks"
  run bash "$ROOT_DIR/scripts/verify.sh"
fi

run mkdir -p "$OUT_DIR"

build_mac() {
  if [[ "$(uname -s)" != "Darwin" ]]; then
    echo "Skipping macOS packaging (not running on Darwin)."
    return
  fi
  echo "==> Packaging macOS Desktop (DMG + ZIP)"
  run npm --prefix apps/desktop run dist:mac
  if [[ "$DRY_RUN" -eq 0 ]]; then
    find "$ROOT_DIR/apps/desktop/dist" -maxdepth 1 -type f \( -name '*.dmg' -o -name '*.zip' \) -exec cp -f {} "$OUT_DIR/" \;
  fi
}

build_android() {
  echo "==> Packaging Android Release APK"
  run bash "$ROOT_DIR/scripts/build-android.sh" release
  if [[ "$DRY_RUN" -eq 0 ]]; then
    local apk="$ROOT_DIR/android/app/build/outputs/apk/release/app-release.apk"
    if [[ -f "$apk" ]]; then
      cp -f "$apk" "$OUT_DIR/TokenFly-${VERSION}-android-release.apk"
    fi
  fi
}

build_relay_docker() {
  if ! command -v docker >/dev/null 2>&1; then
    echo "Skipping relay Docker build (docker CLI not found)."
    return
  fi
  echo "==> Building Relay Docker image (tokenfly-relay:${VERSION})"
  run docker build -f "$ROOT_DIR/deploy/Dockerfile" -t "tokenfly-relay:${VERSION}" -t "tokenfly-relay:latest" "$ROOT_DIR"
}

deploy_relay_cf() {
  echo "==> Deploying Relay to Cloudflare Workers + D1 + DO"
  if [[ "$DRY_RUN" -eq 1 ]]; then
    bash "$ROOT_DIR/scripts/deploy-relay-cf.sh" --dry-run
  else
    bash "$ROOT_DIR/scripts/deploy-relay-cf.sh"
  fi
}

case "$TARGET" in
  mac) build_mac ;;
  android) build_android ;;
  relay-docker) build_relay_docker ;;
  relay-cf) deploy_relay_cf ;;
  all)
    build_mac
    build_android
    build_relay_docker
    ;;
esac

if [[ "$DRY_RUN" -eq 0 ]] && [[ -d "$OUT_DIR" ]]; then
  if find "$OUT_DIR" -maxdepth 1 -type f ! -name 'SHA256SUMS.txt' | grep -q .; then
    echo "==> Generating SHA256SUMS.txt in $OUT_DIR"
    (
      cd "$OUT_DIR"
      rm -f SHA256SUMS.txt
      if command -v shasum >/dev/null 2>&1; then
        shasum -a 256 -- * > SHA256SUMS.txt
      elif command -v sha256sum >/dev/null 2>&1; then
        sha256sum -- * > SHA256SUMS.txt
      fi
      ls -lh
    )
  fi
fi

echo "Release pipeline finished."
