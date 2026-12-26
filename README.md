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

## Account sync with Firebase login (account list only)

Since v1.1.0 the app has an optional username/password-style account
system: register or log in with **email + password** (PC sidebar /
Android account list → *Account sync (Firebase)* → **Log in /
Register**), and the **account list** syncs through Firestore to every
device logged in with the same email. Only **Gmail addresses** may
register/log in (temp mail and other domains are rejected). Log out
any time; the local list stays on the device. Logged out (or offline)
the app works local-only exactly as before. (Google Drive folder sync
was removed in v1.1.1 — Firebase login sync replaces it; old saved
folder settings are ignored.)

**Forgot password?** in the login dialog sends a Firebase password
reset email. Registering sends an **email verification** mail; the
sidebar/account list shows **Verified ✓** or **Email not verified**
with **Resend verification** and **Check verification** buttons.

What syncs is the whitelisted account list (names, groups,
colors, pinned/working, usage tracker, `updatedAt`; deletions travel
as tombstones; per account the newer `updatedAt` wins). It is stored
as one Firestore document, `users/{uid}`, holding that payload as a
JSON string. **Passwords and logged-in sessions never sync** — the
Firebase password is only sent to Google's auth endpoint and is never
stored; each device keeps its own isolated sessions and signs in to
each service separately. Only a refresh token is kept on the device
(PC: `firebase-auth.json` in userData, encrypted with Electron
safeStorage/OS keychain when available; Android: AES-GCM encrypted
with an Android KeyStore key), so you stay logged in across restarts.

### One-time Firebase project setup (maintainer)

1. [Firebase console](https://console.firebase.google.com/) → create a
   project (free Spark plan is plenty; no card needed).
2. **Authentication** → Sign-in method → enable **Email/Password**.
3. **Firestore Database** → create database (production mode).
4. Firestore → **Rules**: each user may only touch their own document:

   ```
   rules_version = '2';
   service cloud.firestore {
     match /databases/{database}/documents {
       match /users/{uid} {
         allow read, write: if request.auth != null && request.auth.uid == uid;
       }
     }
   }
   ```

5. Project settings → Your apps → add a **Web app**, copy its
   `apiKey` and `projectId` into **both** config files (the apiKey is
   a project identifier, not a secret — the rules above are the
   protection):
   - `pc/src/firebase-config.js`
   - `android/app/src/main/java/com/multiaccountmanager/app/FirebaseConfig.kt`

Until step 5 is done the shipped TODO placeholders make the app show
"Firebase sync is not set up yet" and run local-only.


## Customization

**Settings** (PC sidebar / Android list screen) — saved on that device
only, applied immediately on PC:

- Theme: System / Dark / Light
- Accent color (8 choices)
- Sort accounts: Pinned first / Name (A-Z) / Recently used /
  Reset soonest / Usage lowest (accounts without a reset time or usage
  value sort last in those two modes)
- List density: Comfortable / Compact
- Font size (PC slider 12-18px; Android Small/Medium/Large/Extra large)
- Sidebar width slider (PC only, 220-420px)
- Show/hide the email label in the account list

**Per account** (Add/Edit dialog, synced with the account list):

- Icon color (Auto = service color, or pick one)
- Custom icon letters (max 2; blank = initials from the name)
- Pin/favorite: pinned accounts sit in a **★ Pinned** section near the top
  (PC: star button on the row; Android: long-press → Pin to top)
- **Working set** — mark the accounts you are actually working with now
  (e.g. 3 of your 5 Claude accounts): the **○ Work / ● Working** pill on
  each card toggles it (also a checkbox in Add/Edit; Android long-press
  too), and the flag syncs. Working accounts leave their group: while
  their reset is still ahead they sit in an **⏳ Working — waiting for
  reset** section (soonest reset first, countdown on the card), and when
  the reset time arrives they move up into **▶ Ready to continue** —
  click/tap that exact account to continue, no guessing. Accounts not
  in the working set stay in their pinned/group sections, dimmed while
  a working set exists, and never enter Ready even if an old reset time
  has passed.
- **Usage tracker** (manual — the app cannot read a service's real
  usage): usage percent (0-100, blank = not tracked), reset date/time,
  and a short note/status. Each account card shows the percent at the
  top right and a professional segmented bar under the name (20 ticks,
  5% each; green under 70%, orange 70-89%, red 90%+) with a reset
  countdown (`resets in 2d 3h`). For a **working** account, when the
  reset time arrives it moves into the **▶ Ready to continue** section
  at the very top with a green **Ready** badge — click/tap it to open
  the account and continue; edit the account to set the next
  usage/reset values and it returns to the Working section. The
  list refreshes every minute, so an account appears there on its own
  when its reset time comes. PC uses a date/time field in the dialog;
  Android uses date + time pickers with a clear button.
- **Extra / referral token tracker** (second tracker per account, for
  e.g. Muse referral tokens beside the free limit): extra usage percent
  (0-100, blank = not tracked) and a short note. When both trackers are
  set, the card stays compact: one line (`Free 80% - resets in 2d 0h |
  Referral 25%`) over two thin stacked bars (free in green/orange/red,
  referral in purple), with notes in the tooltip (PC). With only the
  extra tracker set, the card shows a smaller segmented bar labeled
  **Extra**; both fields sync with the account list. Working accounts are marked in soft blue (light-blue pill/badge
  and border).

Accounts are shown in group sections (ungrouped last). On PC each group
header collapses/expands and that state is remembered; Android shows
group headers with counts. "Recently used" uses a last-opened time kept
only on that device, so opening an account never overwrites a newer
edit from the other device during sync.

Sync runs automatically on start/unlock and after add/edit/delete, and
manually via **Sync now** (when logged in). Merging is per account id:
the copy with the newer `updatedAt` wins; deletions propagate as
tombstones so a deleted account does not reappear from the other
device. Offline/logged out, local work continues and the status line
shows any sync error.

Every card shows its reset time small under the account name
(`⏰ Reset 11:30 PM · in 2h 15m`); tap the clock line to quick-set it
(+1h / +3h / +5h presets, manual date/time, or clear). On PC the app
also auto-detects Claude's limit message on the account page
("Your limit will reset at 11:30 PM") and sets the time by itself.
Only accounts marked working show the pulsing green **● Working**
badge next to the name; tap **○ Work** / **Stop** on the card to toggle.

**Limit resets** (sidebar / account list button) lists every account
with a usage limit reset time, soonest first, with usage % and a live
countdown. **Per-account usage time** ("Today 2h 15m" on the card, local day;
  total kept too)
tracks how long each account was active on that device; it is local
only and never syncs. Account **color** and **pin/favorite** (★) are
set in Add/Edit (PC also has a ☆/★ button on each card; Android:
long-press → Pin to top) and sync with the list.

**Keyboard shortcuts** (PC, and Android with a hardware keyboard):
**Ctrl+1…Ctrl+9** jumps to the Nth account in list order,
**Ctrl+Tab** / **Ctrl+Shift+Tab** cycles to the next/previous account.

## Backup export / import

Settings → **Export backup** saves the account list (names, groups,
colors, tracker, categories/presets) as a JSON file; **Import backup**
merges a backup file back in (newer copy wins, nothing is replaced
wholesale). Passwords and logged-in sessions are never in the file —
sign in again on the new device. Works on PC and Android, and a backup
from one imports on the other.

## Updates (auto-update check)

Current version: **1.1.2** (PC `pc/package.json`, Android `versionName`
1.1.2 / `versionCode` 112). v1.1.2 adds the app icon (Android + PC)
and a polished Android home screen: service filter chips, account
count, prominent sync card and a proper empty state.

The repository and its releases are **public**:
<https://github.com/rayhanuddinemon18850-cpu/multi-account-manager/releases>.
Anyone can download and use the app; your accounts, logins and sessions
stay on your own PC/phone and are never on GitHub.

How it works for end users:

- **PC:** the app checks for a newer version shortly after start/unlock
  (non-blocking) and via the **Check for updates** button in the sidebar.
  If a newer version exists, a banner says **Update available: vX.Y.Z**
  with a **Download & Install** button. It downloads the Windows Setup
  EXE (with progress), starts the installer, and closes the app so the
  installer can overwrite it in place. Accounts and logged-in sessions
  are kept — **install over the old version, never uninstall first**.
  If there is no newer version, the button reports "You're up to date".
- **Android:** tap **Check for updates** on the account list. If a newer
  version exists, a dialog offers **Download & Install**; the APK is
  downloaded and handed to Android's installer, which installs over the
  current app and keeps accounts/logins. Android may first ask you to
  allow this app to install updates — allow it, then tap
  **Check for updates** again.
- People you give the app to only install it once. After that, new
  versions reach them through this update check; nobody needs a link.

### Update URL setting

Both apps have an editable **Update URL** field in Settings, stored only
on that device. The default is:

```
https://api.github.com/repos/rayhanuddinemon18850-cpu/multi-account-manager/releases/latest
```

If the releases page ever moves, paste the new "latest release" API link
there — no rebuild needed. Clearing the field resets it to the default.
(Version 1.0.0 defaulted to a `multi-account-manager-releases` repository
that was never created, so its update check failed with HTTP 404. From
1.0.1, a saved copy of that old default is automatically replaced with
the link above; a custom URL you typed yourself is kept.)
No account, token, or password is needed: the app only reads the public
release listing and downloads the public installer files.

### Publishing a new release (maintainer)

1. Bump the version **before building**, in both places, keeping them in
   step: `version` in `pc/package.json` (and `pc/package-lock.json`),
   and `versionName` + `versionCode` in `android/app/build.gradle.kts`
   (e.g. 1.0.0/100 → 1.0.1/101 → 1.1.0/110). Android refuses to install
   an APK whose `versionCode` is not higher than the installed one.
2. Build the Windows Setup EXE and the Android APK (see below).
3. In this repository, create a release with tag `vX.Y.Z` matching the
   bumped version (e.g. `v1.0.1`) and attach both files: the Windows
   installer whose name contains **Setup** and ends in `.exe`, and the
   `.apk`. (The Portable EXE is not used for updating.)
4. Done: installed apps see the new version on their next start or when
   the user taps **Check for updates**, and offer to download and
   install it over the current version.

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
# Account-list sync payload/merge (plain Node, no Electron):
node test/sync-test.js
# Auto-update version/asset logic (plain Node, no network):
node test/update-test.js
# Firebase account sync vs a fake REST backend (plain Node, no network):
node test/firebase-test.js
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
- Sessions do not sync between PC and phone (by design): sign in once on
  each device. Only the account list syncs, via Firebase login.
- Installers are unsigned (SmartScreen / unknown-sources warnings expected).

## Project layout

```
multi-account-manager-app/
├── pc/                     Electron app (Windows target; also runs on Linux/macOS)
│   ├── src/main.js         partitions, views, IPC, PIN lock
│   ├── src/store.js        account metadata + PIN hash (no passwords)
│   ├── src/sync.js         sync payload + merge by id + updatedAt
│   ├── src/firebase.js     Firebase Auth + Firestore REST account sync
│   ├── src/firebase-config.js  TODO: Firebase apiKey/projectId
│   ├── src/update.js       auto-update check + installer download
│   ├── src/presets.js      service presets
│   ├── src/renderer/       sidebar + toolbar UI
│   └── test/               isolation-test.js, ui-test.js
├── android/                Kotlin + GeckoView app
│   └── app/src/main/java/com/multiaccountmanager/app/
│       ├── MainActivity.kt account list + per-account GeckoSession
│       ├── Accounts.kt     presets, account model, SharedPreferences store
│       ├── Sync.kt         sync payload + merge (AccountListSync)
│       ├── FirebaseSync.kt Firebase Auth + Firestore REST account sync
│       └── FirebaseConfig.kt   TODO: Firebase apiKey/projectId
├── docs/                   screenshots from the UI test
└── .github/workflows/build.yml   APK + EXE builds (unrun)
```
