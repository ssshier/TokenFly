import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DesktopUpdaterCore,
  RELEASES_PAGE_PREFIX,
  compareSemver,
  isTrustedReleaseUrl,
} from '../../packages/platform/src/desktop-updater.ts';

test('compareSemver follows SemVer 2.0.0 numeric and prerelease precedence', () => {
  assert.equal(compareSemver('0.1.0', '0.1.0'), 0);
  assert.ok(compareSemver('v0.2.0', '0.1.9') > 0);
  assert.ok(compareSemver('0.1.10', '0.1.2') > 0);
  assert.ok(compareSemver('1.0.0', '1.0.0-rc.1') > 0);
  assert.ok(compareSemver('1.0.0-alpha.10', '1.0.0-alpha.2') > 0);
  assert.ok(compareSemver('1.0.0-beta', '1.0.0-alpha.99') > 0);
  assert.ok(compareSemver('1.0.0-alpha.1', '1.0.0-alpha') > 0);
  assert.ok(compareSemver('1.0.0-alpha.beta', '1.0.0-alpha.1') > 0);
  assert.equal(compareSemver('not-a-version', '0.1.0'), 0);
});

test('isTrustedReleaseUrl restricts release links to the TokenFly GitHub releases prefix', () => {
  assert.equal(isTrustedReleaseUrl(RELEASES_PAGE_PREFIX), true);
  assert.equal(isTrustedReleaseUrl(`${RELEASES_PAGE_PREFIX}/tag/v0.2.0`), true);
  assert.equal(isTrustedReleaseUrl(`${RELEASES_PAGE_PREFIX}.evil.example/tag/v0.2.0`), false);
  assert.equal(isTrustedReleaseUrl('https://evil.example/TokenFly/releases'), false);
  assert.equal(isTrustedReleaseUrl(undefined), false);
});

test('DesktopUpdaterCore detects newer release, sanitizes untrusted html_url, and deduplicates concurrent checks', async () => {
  let fetchCalls = 0;
  let openedUrl = '';
  const updater = new DesktopUpdaterCore({
    currentVersion: '0.1.0',
    isPackaged: true,
    now: () => 1_700_000_000_000,
    openExternal: async (url) => {
      openedUrl = url;
    },
    fetchImpl: (async (_input, init) => {
      fetchCalls += 1;
      assert.equal(init?.redirect, 'error');
      await new Promise((resolve) => setTimeout(resolve, 20));
      return new Response(JSON.stringify({
        tag_name: 'v0.2.0',
        html_url: 'https://evil.example/phish',
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch,
  });

  const [first, second] = await Promise.all([
    updater.checkForUpdates(),
    updater.checkForUpdates(),
  ]);
  assert.equal(fetchCalls, 1);
  assert.equal(first.status, 'available');
  assert.equal(second.status, 'available');
  assert.equal(first.latestVersion, '0.2.0');
  assert.equal(first.releaseUrl, RELEASES_PAGE_PREFIX);
  assert.equal(first.checkedAt, 1_700_000_000_000);

  await updater.openReleasePage();
  assert.equal(openedUrl, RELEASES_PAGE_PREFIX);
});

test('DesktopUpdaterCore handles 404, up-to-date, invalid metadata, and HTTP errors cleanly', async () => {
  const mk = (response: Response) => new DesktopUpdaterCore({
    currentVersion: '0.2.0',
    isPackaged: false,
    openExternal: async () => {},
    fetchImpl: (async () => response) as typeof fetch,
  });

  const notFound = await mk(new Response('', { status: 404 })).checkForUpdates();
  assert.equal(notFound.status, 'up-to-date');
  assert.equal(notFound.latestVersion, '0.2.0');

  const same = await mk(new Response(JSON.stringify({
    tag_name: 'v0.2.0',
    html_url: `${RELEASES_PAGE_PREFIX}/tag/v0.2.0`,
  }), { status: 200 })).checkForUpdates();
  assert.equal(same.status, 'up-to-date');
  assert.equal(same.releaseUrl, `${RELEASES_PAGE_PREFIX}/tag/v0.2.0`);

  const invalid = await mk(new Response(JSON.stringify({ tag_name: 'nightly' }), { status: 200 })).checkForUpdates();
  assert.equal(invalid.status, 'error');
  assert.match(invalid.error ?? '', /Invalid release version/);

  const rateLimited = await mk(new Response('', { status: 403 })).checkForUpdates();
  assert.equal(rateLimited.status, 'error');
  assert.equal(rateLimited.error, 'HTTP 403');
});
