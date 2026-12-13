#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

WITH_ANDROID=0
WITH_MAC_PACKAGE=0
SKIP_DESKTOP=0

usage() {
  cat <<'EOF'
Usage: scripts/verify.sh [options]

Runs TokenFly typechecks, unit tests, and smoke tests.

Options:
  --skip-desktop      Skip apps/desktop typecheck and smoke test
  --with-mac-package  Also run packaged macOS DMG verification (requires built DMG)
  --with-android      Also assemble Android debug & androidTest APKs
  -h, --help          Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --skip-desktop) SKIP_DESKTOP=1 ;;
    --with-mac-package) WITH_MAC_PACKAGE=1 ;;
    --with-android) WITH_ANDROID=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage; exit 1 ;;
  esac
  shift
done

step() {
  printf '\n==> %s\n' "$1"
}

step "1/4 Checking whitespace & merge markers (git diff --check)"
git diff --check

step "2/4 Running core & relay TypeScript check"
npm run typecheck

step "3/4 Running core & relay unit tests"
npm test

if [[ "$SKIP_DESKTOP" -eq 0 ]]; then
  step "4/4 Running desktop TypeScript check & smoke test"
  npm --prefix apps/desktop run typecheck
  npm --prefix apps/desktop run test:smoke
else
  step "4/4 Skipping desktop checks (--skip-desktop)"
fi

if [[ "$WITH_MAC_PACKAGE" -eq 1 ]]; then
  step "Extra: Verifying packaged macOS DMG"
  npm --prefix apps/desktop run test:mac-package
fi

if [[ "$WITH_ANDROID" -eq 1 ]]; then
  step "Extra: Building Android debug & androidTest APKs"
  bash "$ROOT_DIR/scripts/build-android.sh" test-apks
fi

printf '\nAll requested checks passed.\n'
