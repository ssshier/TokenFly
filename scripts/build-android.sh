#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ANDROID_DIR="$ROOT_DIR/android"

MODE="${1:-release}"

usage() {
  cat <<'EOF'
Usage: scripts/build-android.sh [debug|release|all|test-apks]

Builds Android APKs using the repository Gradle wrapper.
Automatically detects Android Studio's bundled JBR on macOS when JAVA_HOME is unset.

Modes:
  debug       Assemble :app:assembleDebug
  release     Assemble :app:assembleRelease (default; uses release keystore if TOKENFLY_RELEASE_* env vars are set)
  all         Assemble both debug and release APKs
  test-apks   Assemble debug + androidTest APKs for instrumentation testing
EOF
}

if [[ "$MODE" == "-h" || "$MODE" == "--help" ]]; then
  usage
  exit 0
fi

if [[ ! -x "$ANDROID_DIR/gradlew" ]]; then
  echo "Error: $ANDROID_DIR/gradlew not found or not executable." >&2
  exit 1
fi

# Auto-detect Android Studio JBR on macOS if JAVA_HOME is not set.
if [[ -z "${JAVA_HOME:-}" && "$(uname -s)" == "Darwin" ]]; then
  for candidate in \
    "/Applications/Android Studio.app/Contents/jbr/Contents/Home" \
    "$HOME/Applications/Android Studio.app/Contents/jbr/Contents/Home"; do
    if [[ -d "$candidate" ]]; then
      export JAVA_HOME="$candidate"
      echo "Using Android Studio JBR: $JAVA_HOME"
      break
    fi
  done
fi

if [[ "$MODE" == "release" || "$MODE" == "all" ]]; then
  if [[ -n "${TOKENFLY_RELEASE_STORE_FILE:-}" ]]; then
    echo "Release signing configured via TOKENFLY_RELEASE_STORE_FILE."
  else
    echo "Notice: TOKENFLY_RELEASE_STORE_FILE is not set; release APK will fall back to debug signing."
  fi
fi

cd "$ANDROID_DIR"
case "$MODE" in
  debug)
    ./gradlew :app:assembleDebug
    ;;
  release)
    ./gradlew :app:assembleRelease
    ;;
  all)
    ./gradlew :app:assembleDebug :app:assembleRelease
    ;;
  test-apks)
    ./gradlew :app:assembleDebug :app:assembleDebugAndroidTest
    ;;
  *)
    echo "Unknown mode: $MODE" >&2
    usage
    exit 1
    ;;
esac

printf '\nBuilt APK outputs:\n'
find "$ANDROID_DIR/app/build/outputs/apk" -type f -name '*.apk' -print0 2>/dev/null \
  | xargs -0 ls -lh 2>/dev/null || true
