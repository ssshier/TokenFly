<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/tokenfly-icon-dark.svg">
  <img src="assets/tokenfly-icon.svg" alt="TokenFly" width="84" height="84">
</picture>

# TokenFly

A local-first, end-to-end encrypted multi-agent coding workbench & mobile remote client.

**English** | [简体中文](README.zh-CN.md)

[License: MIT](LICENSE) · Node.js 24+ · TypeScript · Electron · Android · Noise_XX E2EE · WebRTC · macOS · Windows

</div>

## Overview

TokenFly lets you run and control local Coding Agents on your workstation from a unified desktop workbench or an Android phone. The desktop app and `tokenfly` CLI host the local execution core; paired phones connect through a self-hosted relay and automatically upgrade to direct WebRTC DataChannel connections when network conditions allow.

All session traffic between your workstation and mobile device is end-to-end encrypted with `Noise_XX_25519_ChaChaPoly_SHA256` — the relay forwards ciphertext only and never holds E2EE keys or message queues. Agents execute under the host OS user's permissions; workspace registration restricts TokenFly's scope and is **not** an OS-level sandbox (see [Security & Data](docs/security.md)).

| Dimension | Design |
| --- | --- |
| Coding Agents | Unified ACP (`@agentclientprotocol/sdk`) adapters for **Codex CLI**, **Claude Code** (`claude-agent-acp`), **OpenCode**, **Pi Agent**, and **OMP** (Oh My Pi) |
| Encryption & Trust | `Noise_XX_25519_ChaChaPoly_SHA256` E2EE sessions, P-256 signed relay routing with persistent nonce replay protection, one-time QR pairing, per-client `roomId` & `revocationEpoch` |
| Transport & Relay | 0-RTT relay auth, host single-connection multi-room multiplexing, Trickle ICE WebRTC DataChannel direct upgrade, and fast recovery across sleep or network handoffs |
| Local Storage | SQLite WAL v2 (`node:sqlite`) AES-256-GCM sealed session snapshots & tombstones, Electron `safeStorage` / `0600` key protection, Android Keystore + per-host encrypted image cache |
| Self-Hosted Relay | Dual deployment modes — **VPS** (Node + SQLite + Docker Compose + Caddy) and **Cloudflare Workers + D1 + Durable Objects** (Free-plan ready) with Web Admin Console |

## Features

| Area | Capabilities |
| --- | --- |
| **Multi-Agent Workbench** | Create and manage Codex CLI, Claude Code, OpenCode, Pi Agent, and OMP sessions in one place; inspect streaming replies, reasoning blocks, tool calls, permission requests, and live model/skill pickers |
| **Mobile Remote Control** | One-time QR code or gallery image pairing, multi-device management & instant revocation, workspace file browser & Git diff viewer, image/file attachments with `sharp` WebP thumbnails, and resilient reconnect |
| **Session & History Sync** | Group sessions by agent or workspace directory, pin and archive, import recent native agent sessions, paginate older history on demand, and preserve concurrent session ordering |
| **Desktop Client** | Electron + React workbench with Markdown rendering, Shiki syntax highlighting and one-click code/file copy, inline diff viewer, workspace inspector, timeline minimap, light/dark themes, macOS template tray icon, adaptive single-row composer toolbar, and 4 locales (`zh` / `en` / `ja` / `ko`) |
| **Android Client** | Native Kotlin + Jetpack Compose + Material 3 client with compact responsive layout, QR scanning, host-isolated AES-GCM image cache (`100 MiB` cap), `allowBackup=false`, and 4 locales |
| **Self-Hosted Relay** | Zero-knowledge ciphertext forwarding with email accounts, device management, ICE/STUN/TURN config (optional AES-256-GCM secret encryption), health checks, optional country allowlists, and a built-in Web Admin Console |
| **CLI & Local API** | `tokenfly init`, `doctor`, `relay login`, and `start --pair`; loopback HTTP control API with bearer token auth, `--ephemeral` in-memory mode, and interactive device revocation |

## Platforms

| Platform | UI & Runtime Stack | Build / Package |
| --- | --- | --- |
| **macOS** | Electron + React + bundled Node runtime | `npm run package:mac` → `apps/desktop/dist/TokenFly-*.dmg` / `.zip` / `mac-arm64/TokenFly.app` |
| **Windows** | Electron + React + bundled Node runtime | `npm run package:win` → NSIS `apps/desktop/dist/TokenFly Setup *.exe` |
| **Android** | Kotlin + Jetpack Compose + Material 3 (`minSdk 26`) | `npm run package:android` → `android/app/build/outputs/apk/release/app-release.apk` |
| **CLI / Core** | Node.js 24+ (`node:sqlite`, `node-datachannel`, `sharp`) | `npm run tokenfly -- <command>` |
| **Relay Server** | Node + SQLite (VPS Docker) or Cloudflare Workers + D1 + DO | `npm run deploy:relay:vps` / `npm run deploy:relay:cf` |

## Quick Start

### Connect Mobile from Desktop

Once you have a reachable authenticated relay URL and a **standard user account**:

1. Launch the TokenFly desktop app on your workstation and open **Mobile Pairing**.
2. Enter the relay URL, email, and password (optionally save credentials), then connect and generate a pairing QR code.
3. Scan the QR code on Android (or import it from the photo gallery) to complete pairing. QR codes are short-lived and single-use — display them only in trusted environments.

The desktop app starts its own local execution core on launch; local desktop usage does not require a relay account. Packaged desktop builds do not bundle Codex, Claude Code, OpenCode, or OMP binaries — install and authenticate the agents you want to use on your workstation first. See [User Guide](docs/user-guide.md) for configuration and troubleshooting.

### Run Desktop from Source

Requires **Node.js 24+** and npm:

```bash
git clone https://github.com/ssshier/TokenFly.git
cd TokenFly
npm run setup
npm run desktop:dev
```

Adapters for Codex, Claude Code, and Pi are provided via project dependencies; OpenCode and [OMP](https://github.com/can1357/oh-my-pi) invoke their locally installed CLIs (`opencode acp` / `omp acp`).

### Use the CLI

```bash
npm ci
npm run tokenfly -- init --workspace /path/to/workspace
npm run tokenfly -- doctor

# Sign in to your relay and save encrypted credentials (set RELAY_PASSWORD in your shell first)
node apps/tokenfly/src/cli.ts relay login https://relay.example.com \
  --username you@example.com --password "$RELAY_PASSWORD"

# Start the execution core, connect to the relay, and print a pairing QR code
npm run tokenfly -- start --pair
```

`relay login` encrypts and stores credentials locally (`~/.tokenfly/relay-credentials.enc`) so subsequent runs reconnect automatically. Avoid passing plaintext passwords directly on the command line where shell history or process listings could expose them.

## Building & Deployment

```bash
# Install root and desktop dependencies
npm run setup

# Package desktop & mobile clients
npm run package:mac              # macOS DMG / ZIP / .app (host architecture)
npm run package:win              # Windows x64 NSIS installer
npm run package:android          # Android Release APK (or package:android:debug)

# Deploy self-hosted relay (choose either mode)
npm run deploy:relay:vps         # VPS Docker Compose + Caddy build & /healthz check
npm run deploy:relay:cf          # Cloudflare D1 migrations + Workers/DO deploy
npm run relay:cf:dev             # Local Cloudflare Workers + D1 + DO dev server

# Unified release pipeline (verify + build + collect into dist-release/ + SHA256SUMS.txt)
npm run release -- --target all
```

Without Apple signing/notarization credentials, macOS packages are ad-hoc signed for local use; Android Release builds fall back to debug signing when release keystore env vars are not set. See [Development, Build & Testing](docs/development.md) and [Relay Deployment](docs/relay-development.md) for full options.

## Development

```bash
# Full local verification (git diff --check + core/relay/desktop typecheck & tests)
npm run verify

# Individual checks & tests
npm run typecheck:all            # TypeScript check across core, relay, and desktop
npm test                         # Core & relay Node unit/integration tests
npm run test:relay               # Relay-only tests
npm run test:desktop             # Desktop build & Electron smoke test
npm run test:mac-package         # End-to-end verification of packaged macOS DMG

# Isolated ACP smoke tests (requires corresponding agent CLI/auth)
node scripts/smoke-acp.ts codex
node scripts/smoke-acp.ts opencode
node scripts/smoke-acp.ts pi
node scripts/smoke-acp.ts omp

# Regenerate Android Lucide icons & cross-platform app icons / theme tokens
npm run icons:generate
npm run theme:generate
```

### Workspace Structure

| Directory / Package | Responsibility |
| --- | --- |
| `apps/desktop` | Electron + React desktop workbench, workspace inspector, diff/file preview, and native tray |
| `apps/tokenfly` | Local execution core, CLI (`init`, `doctor`, `relay`, `start`), and loopback control API |
| `apps/relay` | Authenticated relay server & Web Admin Console (shared `core/` + Node VPS & `cloudflare/` adapters) |
| `android` | Kotlin + Jetpack Compose + Material 3 Android client and instrumented tests |
| `packages/acp-client` | Agent Client Protocol (ACP) JSON-RPC client transport |
| `packages/core` | Session lifecycle manager, agent adapters (`codex`/`claude`/`opencode`/`pi`/`omp`), skills, and media thumbnails |
| `packages/crypto` | `Noise_XX_25519_ChaChaPoly_SHA256` handshake, framing, keystore, and QR pairing authorization |
| `packages/protocol` | Shared agent kinds, history pagination contracts, relay auth schemas, and E2EE remote RPC protocol |
| `packages/relay-client` | P-256 signed relay client with 0-RTT auth, room multiplexing, and reconnect state machine |
| `packages/storage` | SQLite WAL v2 AES-256-GCM encrypted session store, tombstones, and timeline search |
| `packages/transport` | Trickle ICE WebRTC DataChannel direct transport (`node-datachannel`) |
| `packages/workspace` | Safe workspace file browser, symlink guards, and Git status/diff inspection |
| `packages/platform` | OS-specific helpers (`darwin`, `win32`, `linux`) and desktop updater |
| `packages/theme` | Unified design tokens, palette, and app icon definitions |
| `deploy` | VPS (`Dockerfile`, `compose.yaml`, `Caddyfile`) and Cloudflare (`wrangler.toml`, D1 migrations) deployment templates |
| `scripts` | Verification, packaging, Android build, relay deployment, release, icon generation, and smoke-test scripts |
| `tests` | Node unit/integration tests and Android interoperability fixtures |
| `experiments/noise-interop` | Standalone cross-language Noise protocol interoperability experiment |

## Documentation

- [docs/user-guide.md](docs/user-guide.md) — Desktop, CLI, mobile pairing, workspaces, and troubleshooting
- [docs/design-guidelines.md](docs/design-guidelines.md) — Typography, themes, sidebar, composer toolbar, popovers, and UI acceptance checks
- [docs/development.md](docs/development.md) — Prerequisites, cross-platform builds, signing, Android instrumented tests, and icon generation
- [docs/relay-development.md](docs/relay-development.md) — Relay accounts, API, VPS Docker & Cloudflare Workers/D1/DO deployment, upgrades, and backups
- [docs/session-history-sync.md](docs/session-history-sync.md) — History synchronization protocol, caching, native session import, and boundaries
- [docs/api.md](docs/api.md) — Loopback control API, mobile E2EE RPC protocol, and interface boundaries
- [docs/security.md](docs/security.md) — Keys, credentials, permission boundaries, device revocation, and backup/recovery
- [deploy/cloudflare/README.md](deploy/cloudflare/README.md) — Step-by-step Cloudflare Workers + D1 + Durable Objects deployment guide
- [experiments/noise-interop/README.md](experiments/noise-interop/README.md) — Standalone cross-language Noise interop lab

## Acknowledgments

- Multi-agent integration is built on the **Agent Client Protocol (ACP)**.
- Code & file syntax highlighting is powered by **Shiki**, UI icons by **Lucide**, and agent brand icons by **Magpie**.

## License

TokenFly is licensed under the MIT License. See [LICENSE](LICENSE).
