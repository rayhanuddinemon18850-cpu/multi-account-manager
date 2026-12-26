'use strict';

// Auto-update check (PC). The app asks the public GitHub repository's
// "latest release" API URL whether a newer version exists and, if so,
// downloads the Windows Setup EXE asset from that release. The URL is
// editable in Settings (stored locally), so it can be pointed elsewhere
// without a rebuild.
// No tokens or secrets are used or stored — this only reads a public
// release listing and downloads a public asset.

const fs = require('fs');
const https = require('https');
const http = require('http');
const path = require('path');

const DEFAULT_UPDATE_URL =
  'https://api.github.com/repos/rayhanuddinemon18850-cpu/multi-account-manager/releases/latest';

// Pre-1.0.1 builds defaulted to a releases repository that was never
// created, so update checks failed with HTTP 404. Installs that still
// have that old default saved in Settings are migrated to the real
// public repository; a genuinely custom URL is left untouched.
const LEGACY_UPDATE_URL =
  'https://api.github.com/repos/rayhanuddinemon18850-cpu/multi-account-manager-releases/releases/latest';

function migrateUpdateUrl(url) {
  const value = String(url || '').trim();
  if (!value) return DEFAULT_UPDATE_URL;
  const normalized = value.replace(/\/+$/, '').toLowerCase();
  if (normalized === LEGACY_UPDATE_URL.toLowerCase()) return DEFAULT_UPDATE_URL;
  return value;
}

// "v1.2.3" / "1.2.3" -> [1, 2, 3]; anything else -> null.
function parseVersion(value) {
  const match = String(value || '').trim().match(/^v?(\d+)\.(\d+)\.(\d+)/i);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

// -1 / 0 / 1, or null when either version cannot be parsed.
function compareVersions(a, b) {
  const va = parseVersion(a);
  const vb = parseVersion(b);
  if (!va || !vb) return null;
  for (let i = 0; i < 3; i += 1) {
    if (va[i] !== vb[i]) return va[i] < vb[i] ? -1 : 1;
  }
  return 0;
}

// The Windows installer asset: name contains "Setup" and ends in .exe.
// (The Portable EXE is deliberately not used for updating.)
function pickSetupAsset(assets) {
  if (!Array.isArray(assets)) return null;
  return assets.find((asset) =>
    asset && typeof asset.name === 'string' &&
    /setup/i.test(asset.name) && /\.exe$/i.test(asset.name) &&
    typeof asset.browser_download_url === 'string') || null;
}

// Turn a GitHub latest-release JSON body into an update decision.
function evaluateRelease(release, currentVersion) {
  const tag = release && (release.tag_name || release.name);
  const latest = parseVersion(tag);
  if (!latest) throw new Error('No version found in the update information.');
  const latestVersion = latest.join('.');
  const cmp = compareVersions(latestVersion, currentVersion);
  if (cmp === null) throw new Error('Could not compare versions.');
  if (cmp <= 0) {
    return { updateAvailable: false, currentVersion, latestVersion };
  }
  const asset = pickSetupAsset(release.assets);
  return {
    updateAvailable: true,
    currentVersion,
    latestVersion,
    downloadUrl: asset ? asset.browser_download_url : '',
    fileName: asset ? asset.name : '',
    releaseUrl: release.html_url || '',
  };
}

function fetchJson(url, redirectsLeft = 5) {
  return new Promise((resolve, reject) => {
    let target;
    try { target = new URL(url); } catch (_) {
      reject(new Error('Update URL is not a valid link.'));
      return;
    }
    if (target.protocol !== 'https:' && target.protocol !== 'http:') {
      reject(new Error('Update URL must start with https://'));
      return;
    }
    const lib = target.protocol === 'https:' ? https : http;
    const req = lib.get(target, {
      headers: {
        'User-Agent': 'Multi-Account-Manager',
        Accept: 'application/vnd.github+json',
      },
      timeout: 15000,
    }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        if (redirectsLeft <= 0) { reject(new Error('Too many redirects.')); return; }
        resolve(fetchJson(new URL(res.headers.location, target).toString(), redirectsLeft - 1));
        return;
      }
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          const err = new Error('Update check failed (HTTP ' + res.statusCode + ').');
          err.statusCode = res.statusCode;
          reject(err);
          return;
        }
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch (_) {
          reject(new Error('Update information could not be read.'));
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error('Update check timed out.')));
    req.on('error', reject);
  });
}


// GitHub's unauthenticated API allows only 60 requests/hour per IP, so
// shared IPs hit HTTP 403/429. Fallback: github.com/.../releases/latest
// redirects to .../releases/tag/vX.Y.Z — the tag alone is enough, and
// the Setup asset name follows a fixed pattern.
function fallbackInfoFromApiUrl(url) {
  const m = String(url || '').match(
    /api\.github\.com\/repos\/([^/]+)\/([^/]+)\/releases\/latest/i);
  if (!m) return null;
  const owner = m[1]; const repo = m[2];
  return {
    owner, repo,
    latestPageUrl: 'https://github.com/' + owner + '/' + repo + '/releases/latest',
  };
}

function evaluateFallbackTag(tag, currentVersion, info) {
  const latest = parseVersion(tag);
  if (!latest) throw new Error('No version found in the update information.');
  const latestVersion = latest.join('.');
  const cmp = compareVersions(latestVersion, currentVersion);
  if (cmp === null) throw new Error('Could not compare versions.');
  if (cmp <= 0) return { updateAvailable: false, currentVersion, latestVersion };
  const fileName = 'Multi.Account.Manager.Setup.' + latestVersion + '.exe';
  return {
    updateAvailable: true,
    currentVersion,
    latestVersion,
    downloadUrl: 'https://github.com/' + info.owner + '/' + info.repo +
      '/releases/download/v' + latestVersion + '/' + fileName,
    fileName,
    releaseUrl: 'https://github.com/' + info.owner + '/' + info.repo +
      '/releases/tag/v' + latestVersion,
  };
}

// GET the latest-release page WITHOUT following redirects; resolves
// with the Location header (…/releases/tag/vX.Y.Z).
function fetchRedirectLocation(url) {
  return new Promise((resolve, reject) => {
    let target;
    try { target = new URL(url); } catch (_) {
      reject(new Error('Update URL is not a valid link.')); return;
    }
    const lib = target.protocol === 'https:' ? https : http;
    const req = lib.get(target, {
      headers: { 'User-Agent': 'Multi-Account-Manager' }, timeout: 15000,
    }, (res) => {
      res.resume();
      if (res.headers.location) { resolve(res.headers.location); return; }
      reject(new Error('Update check failed (HTTP ' + res.statusCode + ').'));
    });
    req.on('timeout', () => req.destroy(new Error('Update check timed out.')));
    req.on('error', reject);
  });
}

async function checkViaFallback(url, currentVersion, fetchLocation) {
  const info = fallbackInfoFromApiUrl(url);
  if (!info) throw new Error('Could not check for updates. Please try again later.');
  const location = await (fetchLocation || fetchRedirectLocation)(info.latestPageUrl);
  const m = String(location).match(/\/releases\/tag\/(v?\d+\.\d+\.\d+)/i);
  if (!m) throw new Error('Could not check for updates. Please try again later.');
  return evaluateFallbackTag(m[1], currentVersion, info);
}

async function checkForUpdate(updateUrl, currentVersion, deps) {
  const url = migrateUpdateUrl(updateUrl);
  try {
    const release = await ((deps && deps.fetchJson) || fetchJson)(url);
    return evaluateRelease(release, currentVersion);
  } catch (err) {
    // Rate-limited (403/429): fall back to the github.com redirect,
    // which is not API-rate-limited.
    if (err && (err.statusCode === 403 || err.statusCode === 429)) {
      try {
        return await checkViaFallback(url, currentVersion, deps && deps.fetchLocation);
      } catch (_) {
        throw new Error('Could not check for updates. Please try again later.');
      }
    }
    throw err;
  }
}

// Download a file, following redirects (GitHub asset downloads redirect to
// storage). onProgress(receivedBytes, totalBytesOr0) is called as data
// arrives. Resolves with the saved file path.
function downloadFile(url, destPath, onProgress, redirectsLeft = 8) {
  return new Promise((resolve, reject) => {
    let target;
    try { target = new URL(url); } catch (_) {
      reject(new Error('Download link is not valid.'));
      return;
    }
    if (target.protocol !== 'https:' && target.protocol !== 'http:') {
      reject(new Error('Download link must start with https://'));
      return;
    }
    const lib = target.protocol === 'https:' ? https : http;
    const req = lib.get(target, {
      headers: { 'User-Agent': 'Multi-Account-Manager' },
      timeout: 60000,
    }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        if (redirectsLeft <= 0) { reject(new Error('Too many redirects.')); return; }
        resolve(downloadFile(
          new URL(res.headers.location, target).toString(), destPath, onProgress, redirectsLeft - 1));
        return;
      }
      if (res.statusCode < 200 || res.statusCode >= 300) {
        res.resume();
        reject(new Error('Download failed (HTTP ' + res.statusCode + ').'));
        return;
      }
      const total = Number(res.headers['content-length']) || 0;
      let received = 0;
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      const out = fs.createWriteStream(destPath);
      res.on('data', (chunk) => {
        received += chunk.length;
        if (onProgress) onProgress(received, total);
      });
      res.pipe(out);
      out.on('finish', () => out.close(() => resolve(destPath)));
      out.on('error', (err) => { try { fs.unlinkSync(destPath); } catch (_) {} reject(err); });
      res.on('error', (err) => { out.destroy(); reject(err); });
    });
    req.on('timeout', () => req.destroy(new Error('Download timed out.')));
    req.on('error', reject);
  });
}

module.exports = {
  DEFAULT_UPDATE_URL,
  LEGACY_UPDATE_URL,
  migrateUpdateUrl,
  parseVersion,
  compareVersions,
  pickSetupAsset,
  evaluateRelease,
  checkForUpdate,
  checkViaFallback,
  fallbackInfoFromApiUrl,
  evaluateFallbackTag,
  downloadFile,
};
