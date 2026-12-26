'use strict';

// Headless UI test: launches the REAL app (src/main.js) under Xvfb with a
// throwaway userData dir, adds two accounts through the renderer's own IPC
// API, switches between them, loads the PUBLIC Claude and Muse login pages
// in their separate session partitions (no login, no credentials), reports
// what renders, and saves screenshots to ../docs/.
//
// Run: xvfb-run -a npx electron --no-sandbox test/ui-test.js

const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mam-ui-test-'));
app.setPath('userData', tmpDir);
// TEST HARNESS ONLY (never in the shipped app): this VM's egress proxy
// presents its own CA, which Chromium rejects; ignoring cert errors here
// only lets the test observe what the public pages render through it.
app.commandLine.appendSwitch('ignore-certificate-errors');
const docsDir = path.join(__dirname, '..', '..', 'docs');
fs.mkdirSync(docsDir, { recursive: true });

require('../src/main.js'); // registers its own whenReady handler first

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(label, fn, timeoutMs = 30000) {
  const start = Date.now();
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() - start > timeoutMs) throw new Error('Timed out waiting for: ' + label);
    await sleep(500);
  }
}

function accountViews(win) {
  return win.contentView.children.filter((c) => c.webContents && c.webContents !== win.webContents);
}

async function describeView(view, label) {
  const wc = view.webContents;
  let bodyText = '';
  try {
    bodyText = await wc.executeJavaScript(
      'document.body ? document.body.innerText.replace(/\\s+/g, " ").slice(0, 300) : ""'
    );
  } catch (err) {
    bodyText = '(could not read body: ' + err.message + ')';
  }
  console.log(`PAGE ${label}: url=${wc.getURL()}`);
  console.log(`PAGE ${label}: title=${JSON.stringify(wc.getTitle())}`);
  console.log(`PAGE ${label}: bodyText=${JSON.stringify(bodyText)}`);
  return { url: wc.getURL(), title: wc.getTitle(), bodyText };
}

app.whenReady().then(async () => {
  try {
    const win = await waitFor('main window', () => BrowserWindow.getAllWindows()[0]);
    await waitFor('renderer api', () =>
      win.webContents.executeJavaScript('Boolean(window.api)').catch(() => false));
    await sleep(1000);
    console.log('PASS: app launched headlessly, renderer IPC bridge available');

    // Add two accounts exactly as the UI does (through window.api).
    const added = await win.webContents.executeJavaScript(`(async () => {
      const claude = await window.api.addAccount({
        name: 'Claude - Test', service: 'claude',
        emailLabel: 'test@example.com', startUrl: 'https://claude.ai'
      });
      const muse = await window.api.addAccount({
        name: 'Muse - Test', service: 'muse',
        emailLabel: '', startUrl: 'https://muse.ai'
      });
      return { claudeId: claude.id, museId: muse.id };
    })()`);
    assert.ok(added.claudeId && added.museId && added.claudeId !== added.museId);
    await sleep(500);
    const listCount = await win.webContents.executeJavaScript(
      "document.querySelectorAll('.account-item').length");
    assert.strictEqual(listCount, 2);
    console.log('PASS: add-account flow works, sidebar shows 2 accounts');

    // Activate Claude account; wait for its view to load the public page.
    await win.webContents.executeJavaScript(
      `window.api.activateAccount(${JSON.stringify(added.claudeId)})`);
    const claudeView = await waitFor('claude account view', () => accountViews(win)[0]);
    await waitFor('claude.ai load', async () => {
      const wc = claudeView.webContents;
      return !wc.isLoading() && wc.getURL().startsWith('https://claude.ai') ? true : false;
    }, 60000).catch(() => console.log('NOTE: claude.ai still loading after 60s, describing current state'));
    const claudePage = await describeView(claudeView, 'Claude (public, not logged in)');

    // Switch to Muse account; Claude view must stay alive in background.
    await win.webContents.executeJavaScript(
      `window.api.activateAccount(${JSON.stringify(added.museId)})`);
    await waitFor('second account view', () =>
      accountViews(win).length === 2 ? true : false);
    const museView = accountViews(win).find((v) => v !== claudeView);
    await waitFor('muse.ai load', async () => {
      const wc = museView.webContents;
      return !wc.isLoading() && wc.getURL().startsWith('https://muse.ai') ? true : false;
    }, 60000).catch(() => console.log('NOTE: muse.ai still loading after 60s, describing current state'));
    const musePage = await describeView(museView, 'Muse (public, not logged in)');
    console.log('PASS: switch-account flow works, both account views alive simultaneously');

    // Switch back to Claude to prove the first session/view survived.
    await win.webContents.executeJavaScript(
      `window.api.activateAccount(${JSON.stringify(added.claudeId)})`);
    await sleep(1500);
    const urlBox = await win.webContents.executeJavaScript(
      "document.getElementById('urlBox').textContent");
    console.log('URL box after switching back to Claude: ' + urlBox);
    assert.ok(urlBox.includes('claude.ai'), 'toolbar URL should show claude.ai after switch back');
    console.log('PASS: switching back restores the Claude account view');

    // Screenshots: whole window + active account view.
    await sleep(1000);
    const winShot = await win.webContents.capturePage();
    fs.writeFileSync(path.join(docsDir, 'screenshot-pc.png'), winShot.toPNG());
    console.log('SCREENSHOT: docs/screenshot-pc.png (' + winShot.getSize().width + 'x' + winShot.getSize().height + ')');
    try {
      const viewShot = await claudeView.webContents.capturePage();
      fs.writeFileSync(path.join(docsDir, 'screenshot-pc-claude-view.png'), viewShot.toPNG());
      console.log('SCREENSHOT: docs/screenshot-pc-claude-view.png (' + viewShot.getSize().width + 'x' + viewShot.getSize().height + ')');
    } catch (err) {
      console.log('NOTE: account view screenshot failed: ' + err.message);
    }

    console.log('SUMMARY claude: ' + JSON.stringify(claudePage));
    console.log('SUMMARY muse: ' + JSON.stringify(musePage));
    console.log('ALL UI TESTS PASSED');
    app.exit(0);
  } catch (err) {
    console.error('UI TEST FAILED:', err);
    app.exit(1);
  }
});
