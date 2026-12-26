# Multi Account Manager

A **multi-login browser app** for PC and Android. Each account (Muse, Claude,
Google, Gmail, Cartesia, Fish Audio, Facebook, or any custom URL) keeps its
own **separate, persistent logged-in session inside the app**, so you can
switch accounts without logging out and back in.

This is a real installable app, not a tracker. First run starts empty — no
accounts, emails, or passwords are seeded. **The app never stores passwords.**
You sign in on each service's own page; the resulting session cookies live
only in that account's isolated browser storage.

![PC app screenshot](docs/screenshot-pc.png)

## How session isolation works

### PC (Electron, `pc/`)

- Every account gets its own Electron session partition:
  `persist:acct-<account-id>` (see `partitionFor` in `pc/src/main.js`).
  Partitions have separate cookies, localStorage, IndexedDB, and cache, and
  the `persist:` prefix keeps them on disk between app restarts.
- Each account also gets its own `WebContentsView`. Switching accounts just
  shows/hides views, so background accounts stay exactly as you left them.
- OAuth / "Sign in with Google" popups open in a window that shares **that
  account's** partition, so the login lands in the right account.
- "Clear session / log out" (⎋ icon on the account row) wipes only that
  account's partition (`clearStorageData` + cache + auth cache). Other
  accounts stay logged in. Deleting an account also wipes its session.
- Optional PIN lock: only a salted scrypt hash is stored
  (`pc/src/store.js`); the lock screen shows on start when a PIN is set.
  Account metadata (name, service, email *label*, start URL) is JSON in the
  app's userData directory. There is no password field anywhere.

### Android (Kotlin + Mozilla GeckoView, `android/`)

Android WebView cannot isolate cookies/storage per account, so the Android
app uses **GeckoView** (Firefox's engine):

- Each account opens a `GeckoSession` built with
  `GeckoSessionSettings.Builder().contextId(accountId)`. Per Mozilla's API
  docs, a contextId "partitions the cookie jars based on the provided IDs"
  and "isolates the browser storage like cookies and localStorage between
  sessions; only sessions that share the same ID share storage data."
- "Clear session / log out" closes that account's session, then calls
  `runtime.storageController.clearDataForSessionContext(accountId)`, which
  deletes only that context's data (Mozilla warns an open session may
  re-accumulate cleared data, hence closing first).
- Account metadata is JSON in SharedPreferences. No passwords stored.
- GeckoView ships one AAR per CPU architecture, so the Gradle build uses
  product flavors: `arm64` (most phones), `arm`, `x86_64` (emulator).

#### GeckoView version verification (2026-12-26)

- Dependency: `org.mozilla.geckoview:geckoview-arm64-v8a:159.0.20261102144711`
  from Mozilla's Maven repository `https://maven.mozilla.org/maven2/`
  (artifact listing:
  https://mvnrepository.com/artifact/org.mozilla.geckoview/geckoview-arm64-v8a/159.0.20261102144711).
- `contextId` API: `GeckoSessionSettings.Builder.contextId(String)` —
  https://searchfox.org/firefox-main/source/mobile/android/geckoview/src/main/java/org/mozilla/geckoview/GeckoSessionSettings.java
- Clear-data API: `StorageController.clearDataForSessionContext(String)` —
  https://mozilla.github.io/geckoview/javadoc/mozilla-central/org/mozilla/geckoview/StorageController.html
- Navigation callback signature
  `onLocationChange(session, url, perms, hasUserGesture)` —
  https://mozilla.github.io/geckoview/javadoc/mozilla-central/org/mozilla/geckoview/GeckoSession.NavigationDelegate.html

## Running the PC app locally

Requires Node.js 20+.

```bash
cd pc
npm install
npm start
```

## Building installers (APK + Windows EXE)

The intended route is the included GitHub Actions workflow,
`.github/workflows/build.yml`. Push this project to a GitHub repo (or run the
workflow manually from the Actions tab) and it will:

- **Android job (Ubuntu):** JDK 17 + Android SDK platform 36 + Gradle 8.14.2,
  runs `gradle :app:assembleArm64Debug`, uploads the debug APK as an artifact.
  Install it on the phone (allow "install from unknown sources" for your
  browser/file manager). Debug APKs are fine for personal use.
- **Windows job (windows runner):** Node 24, `npm ci`, `npm run dist:win`
  (electron-builder, NSIS installer + portable EXE), uploads both `.exe`
  files as an artifact. They are unsigned, so Windows SmartScreen may warn on
  first run ("More info" → "Run anyway").

> **Status: this workflow has not been run yet.** It was written carefully
> against the pinned versions, but the first run may need small fixes
> (especially Android SDK/GeckoView version interplay). Nothing has been
> pushed to GitHub from here.

### Building locally instead

- Windows EXE (on a Windows PC with Node 20+): `cd pc && npm install && npm run dist:win`
  → installers in `pc/dist/`.
- Android APK (needs JDK 17, Android SDK platform 36, Gradle 8.14+):
  `cd android && gradle :app:assembleArm64Debug`
  → APK in `android/app/build/outputs/apk/arm64/debug/`.
  (No Gradle wrapper jar is included; use a system Gradle or Android Studio,
  which can generate the wrapper.)

## Tests

```bash
cd pc
# Session isolation + CRUD + PIN (headless on Linux):
xvfb-run -a npx electron --no-sandbox test/isolation-test.js
# Real app launch: add/switch accounts, load public Claude/Muse pages,
# save screenshots to ../docs/ (headless on Linux):
xvfb-run -a npx electron --no-sandbox test/ui-test.js
```

Verified on 2026-12-26 in a Linux VM (Electron 39.8.10, Xvfb):

- ✅ Two partitions hold different cookies for the same domain independently;
  clearing one leaves the other intact.
- ✅ Account add/update/delete persists to disk; `accounts.json` has no
  password field; PIN stored only as salted scrypt hash, verify works.
- ✅ Real app launches headlessly; add-account and switch-account flows work
  through the renderer's IPC API; switching back restores the first view.
- ✅ `electron-builder --dir` packaging works; the packaged Linux binary
  launches. (Build output was deleted afterwards to save space.)
- ⚠️ Public-page loads from that VM: `https://claude.ai` rendered
  Cloudflare's "Just a moment... Performing security verification" page, and
  `https://muse.ai` failed with `ERR_TUNNEL_CONNECTION_FAILED`. Both are
  artifacts of the VM's egress proxy (it also presents its own TLS CA, which
  the test harness — never the shipped app — was told to ignore). They do
  **not** prove how the pages behave on a normal home connection; that still
  needs a first real sign-in test on the target PC/phone.
- ❌ Android APK not compiled (no Java/Android SDK in the VM) and Windows EXE
  not built (no Windows/Wine in the VM). The GitHub Actions workflow is the
  route for both and is unrun.

## Honest limitations

- **Embedded-browser sign-in can be challenged.** Google, Claude, Muse, and
  Facebook may show extra verification (bot checks, "this browser may not be
  secure", email codes) inside an embedded browser, especially on first
  sign-in or from a new network. 2FA still applies exactly as in a normal
  browser. If a service refuses embedded sign-in entirely, that account
  cannot be used in this app — this can only be confirmed per service with a
  real sign-in attempt.
- **Sessions expire.** Services can log you out after inactivity, password
  changes, or security events. The app preserves sessions; it cannot extend
  them.
- **Anyone with the unlocked device/app can open your logged-in accounts.**
  That is the nature of a multi-login browser. Use the PIN lock (PC), a
  strong device lock (phone), and don't share the device profile.
- PC app denies camera/microphone/location permission requests by default.
- Android app has no PIN lock yet (rely on the phone's lock screen) and no
  file-upload/prompt delegates yet, so some upload dialogs and JS prompts in
  web pages may not work in v0.1.
- No sync between PC and phone: accounts and sessions are per-device. Add the
  same accounts on each device and sign in once on each.
- Installers are unsigned (SmartScreen / unknown-sources warnings expected).

## Project layout

```
multi-account-manager-app/
├── pc/                     Electron app (Windows target; also runs on Linux/macOS)
│   ├── src/main.js         partitions, views, IPC, PIN lock
│   ├── src/store.js        account metadata + PIN hash (no passwords)
│   ├── src/presets.js      service presets
│   ├── src/renderer/       sidebar + toolbar UI
│   └── test/               isolation-test.js, ui-test.js
├── android/                Kotlin + GeckoView app
│   └── app/src/main/java/com/multiaccountmanager/app/
│       ├── MainActivity.kt account list + per-account GeckoSession
│       └── Accounts.kt     presets, account model, SharedPreferences store
├── docs/                   screenshots from the UI test
└── .github/workflows/build.yml   APK + EXE builds (unrun)
```
