import { randomBytes } from 'node:crypto';
import { createAuthenticatedDevelopmentRelay } from './authenticated.ts';
import { DEFAULT_RELAY_ADMIN_EMAIL } from './identity-store.ts';

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index < 0 ? undefined : process.argv[index + 1];
}

const port = Number(argument('--port') ?? process.env.TOKENFLY_RELAY_PORT ?? '8789');
const host = argument('--host') ?? process.env.TOKENFLY_RELAY_HOST ?? '127.0.0.1';
const dataDir = argument('--data-dir') ?? process.env.TOKENFLY_RELAY_DATA_DIR;
const publicUrl = argument('--public-url') ?? process.env.TOKENFLY_RELAY_PUBLIC_URL;
const trustedProxiesRaw = argument('--trusted-proxy-ips') ?? process.env.TOKENFLY_RELAY_TRUSTED_PROXY_IPS;
const trustedProxyIps = trustedProxiesRaw ? trustedProxiesRaw.split(',').map((s) => s.trim()).filter(Boolean) : [];
const maxClientsRaw = argument('--max-clients') ?? process.env.TOKENFLY_RELAY_MAX_CLIENTS;
const maxChallengesRaw = argument('--max-challenges') ?? process.env.TOKENFLY_RELAY_MAX_CHALLENGES;
const maxClients = maxClientsRaw ? Number(maxClientsRaw) : undefined;
const maxChallenges = maxChallengesRaw ? Number(maxChallengesRaw) : undefined;
const providedToken = (argument('--admin-token') ?? process.env.TOKENFLY_RELAY_ADMIN_TOKEN)?.trim().toLowerCase();
const configKey = argument('--config-key') ?? process.env.TOKENFLY_RELAY_CONFIG_KEY;
const configuredAdminAccount = (argument('--admin-account') ?? process.env.TOKENFLY_RELAY_ADMIN_ACCOUNT)?.trim();
const adminAccountUser = !configuredAdminAccount || configuredAdminAccount.toLowerCase() === 'admin'
  ? DEFAULT_RELAY_ADMIN_EMAIL
  : configuredAdminAccount;
const adminAccountPassword = argument('--admin-password') ?? process.env.TOKENFLY_RELAY_ADMIN_PASSWORD;

if (!Number.isInteger(port) || port < 1 || port > 65535 || !host.trim() || (process.argv.includes('--data-dir') && !dataDir)) {
  console.error('Usage: npm run relay:authenticated -- [--host 127.0.0.1] [--port 8789] [--data-dir /absolute/path] [--public-url https://relay.example.com] [--trusted-proxy-ips 127.0.0.1] [--admin-token <64hex>] [--admin-account admin@tokenfly.local] [--admin-password <min12chars>]');
  process.exit(2);
}
if (configuredAdminAccount && !adminAccountPassword) {
  console.error('--admin-account requires --admin-password');
  process.exit(2);
}

const token = providedToken || randomBytes(32).toString('hex');
const relay = createAuthenticatedDevelopmentRelay({
  adminToken: token,
  ...(adminAccountPassword
    ? { adminAccount: { username: adminAccountUser, password: adminAccountPassword } }
    : {}),
  dataDir,
  publicUrl,
  trustedProxyIps,
  allowedCountries: process.env.TOKENFLY_RELAY_ALLOWED_COUNTRIES,
  cloudflaredIps: process.env.TOKENFLY_RELAY_CLOUDFLARED_IPS?.split(','),
  ...(maxClients ? { maxClients } : {}),
  ...(maxChallenges ? { maxChallenges } : {}),
  ...(configKey ? { configKey } : {}),
});
relay.server.on('error', (error) => { console.error(`Relay could not start: ${error.message}`); process.exitCode = 1; });
relay.server.listen(port, host, () => {
  console.log(`TokenFly authenticated relay: http://${host}:${port}${publicUrl ? ` (public: ${publicUrl})` : ''}`);
  console.log(`Relay ID: ${relay.relayId}`);
  console.log(providedToken ? 'Using configured registration token.' : `One-process registration token: ${token}`);
  if (adminAccountPassword) console.log(`Admin account ready: ${adminAccountUser.toLowerCase()} (console available at /)`);
  console.log(dataDir ? 'Endpoint public-key metadata is persisted locally.' : 'Endpoint identities are in memory only.');
  if (!publicUrl) {
    console.log('Loopback mode active; pass --public-url behind a TLS reverse proxy for public deployment.');
  }
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => { void relay.close(); });
