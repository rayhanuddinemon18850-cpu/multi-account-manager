'use strict';

// Auto-update decision logic (plain Node, no Electron, no network):
// version parsing/comparison, Setup-asset picking, release evaluation,
// and the editable Update URL setting.
const assert = require('assert');
const {
  DEFAULT_UPDATE_URL, LEGACY_UPDATE_URL, migrateUpdateUrl,
  parseVersion, compareVersions, pickSetupAsset, evaluateRelease, checkForUpdate,
} = require('../src/update');
const { sanitizeSettings } = require('../src/store');

assert.deepStrictEqual(parseVersion('v1.2.3'), [1, 2, 3]);
assert.deepStrictEqual(parseVersion('1.0.0'), [1, 0, 0]);
assert.strictEqual(parseVersion('latest'), null);
assert.strictEqual(compareVersions('1.0.1', '1.0.0'), 1);
assert.strictEqual(compareVersions('v1.0.0', '1.0.0'), 0);
assert.strictEqual(compareVersions('0.9.9', '1.0.0'), -1);
assert.strictEqual(compareVersions('2.0.0', '10.0.0'), -1);

const assets = [
  { name: 'Multi-Account-Manager-Portable.exe', browser_download_url: 'https://example.com/p.exe' },
  { name: 'Multi-Account-Manager-Setup-1.1.0.exe', browser_download_url: 'https://example.com/s.exe' },
  { name: 'app-arm64-debug.apk', browser_download_url: 'https://example.com/a.apk' },
];
assert.strictEqual(pickSetupAsset(assets).browser_download_url, 'https://example.com/s.exe');
assert.strictEqual(pickSetupAsset([]), null);

const newer = evaluateRelease({ tag_name: 'v1.1.0', assets }, '1.0.0');
assert.strictEqual(newer.updateAvailable, true);
assert.strictEqual(newer.latestVersion, '1.1.0');
assert.strictEqual(newer.downloadUrl, 'https://example.com/s.exe');

const same = evaluateRelease({ tag_name: 'v1.0.0', assets }, '1.0.0');
assert.strictEqual(same.updateAvailable, false);

assert.strictEqual(
  DEFAULT_UPDATE_URL,
  'https://api.github.com/repos/rayhanuddinemon18850-cpu/multi-account-manager/releases/latest');
assert.strictEqual(sanitizeSettings({}).updateUrl, DEFAULT_UPDATE_URL);
// Saved pre-1.0.1 default migrates to the real public repository...
assert.strictEqual(
  sanitizeSettings({ updateUrl: LEGACY_UPDATE_URL }).updateUrl, DEFAULT_UPDATE_URL);
assert.strictEqual(
  sanitizeSettings({ updateUrl: LEGACY_UPDATE_URL + '/' }).updateUrl, DEFAULT_UPDATE_URL);
assert.strictEqual(migrateUpdateUrl(LEGACY_UPDATE_URL), DEFAULT_UPDATE_URL);
assert.strictEqual(migrateUpdateUrl(''), DEFAULT_UPDATE_URL);
// ...while a genuinely custom URL is preserved.
assert.strictEqual(
  migrateUpdateUrl('https://example.com/releases/latest'),
  'https://example.com/releases/latest');
assert.strictEqual(
  sanitizeSettings({ updateUrl: ' https://example.com/releases/latest ' }).updateUrl,
  'https://example.com/releases/latest');
assert.strictEqual(sanitizeSettings({ updateUrl: '' }).updateUrl, DEFAULT_UPDATE_URL);
assert.strictEqual(
  sanitizeSettings({ updateUrl: 'not a link' }, { updateUrl: 'https://example.com/x' }).updateUrl,
  'https://example.com/x');


// 403/429 rate limit -> github.com redirect fallback (mocked, no network).
(async () => {
  const rateLimited = () => {
    const e = new Error('Update check failed (HTTP 403).'); e.statusCode = 403;
    return Promise.reject(e);
  };
  const loc = async (url) => {
    assert.strictEqual(url,
      'https://github.com/rayhanuddinemon18850-cpu/multi-account-manager/releases/latest');
    return 'https://github.com/rayhanuddinemon18850-cpu/multi-account-manager/releases/tag/v1.1.3';
  };
  const r = await checkForUpdate('', '1.1.2', { fetchJson: rateLimited, fetchLocation: loc });
  assert.strictEqual(r.updateAvailable, true);
  assert.strictEqual(r.latestVersion, '1.1.3');
  assert.strictEqual(r.fileName, 'Multi.Account.Manager.Setup.1.1.3.exe');
  assert.strictEqual(r.downloadUrl,
    'https://github.com/rayhanuddinemon18850-cpu/multi-account-manager/releases/download/v1.1.3/Multi.Account.Manager.Setup.1.1.3.exe');
  const upToDate = await checkForUpdate('', '1.1.3', { fetchJson: rateLimited, fetchLocation: loc });
  assert.strictEqual(upToDate.updateAvailable, false);
  // Both fail -> friendly error, no raw HTTP code.
  await assert.rejects(
    checkForUpdate('', '1.1.2', {
      fetchJson: rateLimited,
      fetchLocation: async () => { throw new Error('boom'); },
    }),
    /Could not check for updates\. Please try again later\./);
  console.log('ALL UPDATE TESTS PASSED');
})().catch((e) => { console.error(e); process.exit(1); });

