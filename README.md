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

## Google Drive folder sync (account list only)

PC and Android can share the **account list** through a separate Google
Drive folder — no OAuth app or client secret needed, because Google
Drive itself syncs the folder:

1. Create a separate folder in Google Drive, e.g. `Multi Account Manager`,
   and make sure Google Drive for Desktop syncs it to the PC.
2. **PC:** sidebar → *Google Drive sync* → **Choose Drive folder** → pick
   that synced folder. The app writes/reads
   `multi-account-manager-sync.json` in it.
3. **Android:** **Choose Drive folder** → pick the same Drive folder in
   the system folder picker, then **Sync now**.

What syncs: `id`, `name`, `service`, `url`, `group`, `category` (same as
group), the email *label*, the display customization (`color`, `icon`
letters, `pinned`, `working`), the manual usage tracker (`usagePercent`,
`resetAt`, `usageNote`), the extra/referral-token tracker
(`extraUsagePercent`, `extraUsageNote`), and `updatedAt`. What never syncs: passwords
(none are stored), session cookies, browser storage, the per-device
last-used time, or appearance settings — you still sign in once per
device, and each device keeps its own isolated sessions.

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
manually via **Sync now**. Merging is per account id: the copy with the
newer `updatedAt` wins; deletions propagate as tombstones so a deleted
account does not reappear from the other device. The sync file is a few
KB. If the folder is unavailable (Drive paused/not mounted), local work
continues and the sidebar shows the sync error.

## Updates (auto-update check)

Current version: **1.0.0** (PC `pc/package.json`, Android `versionName`
1.0.0 / `versionCode` 100).

**Nothing is public yet.** The app is ready to auto-update, but the
releases page does not exist / is not public until the owner chooses to
publish it. Until then, update checks simply fail quietly on startup and
a manual check says it could not check — that is expected, not a bug.

How it works for end users (once releases are published):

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
https://api.github.com/repos/rayhanuddinemon18850-cpu/multi-account-manager-releases/releases/latest
```

If the releases page ever moves, paste the new "latest release" API link
there — no rebuild needed. Clearing the field resets it to the default.
No account, token, or password is needed: the app only reads the public
release listing and downloads the public installer files.

### Publishing a release later (maintainer)

When you are ready for other people to receive updates:

1. Create the repository `multi-account-manager-releases` on GitHub (or
   make it public if it already exists). Put **only built installer
   files** there — no source code. The source stays in its private repo.
2. Bump the version **before building**, in both places, keeping them in
   step: `version` in `pc/package.json` (and `pc/package-lock.json`),
   and `versionName` + `versionCode` in `android/app/build.gradle.kts`
   (e.g. 1.0.0/100 → 1.0.1/101 → 1.1.0/110). Android refuses to install
   an APK whose `versionCode` is not higher than the installed one.
3. Build the Windows Setup EXE and the Android APK (see below).
4. In the releases repo, create a release with tag `vX.Y.Z` matching the
   bumped version (e.g. `v1.0.1`) and attach both files: the Windows
   installer whose name contains **Setup** and ends in `.exe`, and the
   `.apk`. (The Portable EXE is not used for updating.)
5. Done: installed apps see the new version on their next start or when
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
# Drive-folder sync merge (plain Node, no Electron):
node test/sync-test.js
# Auto-update version/asset logic (plain Node, no network):
node test/update-test.js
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
  each device. Only the account list syncs, via the Drive folder below.
- Installers are unsigned (SmartScreen / unknown-sources warnings expected).

## Project layout

```
multi-account-manager-app/
├── pc/                     Electron app (Windows target; also runs on Linux/macOS)
│   ├── src/main.js         partitions, views, IPC, PIN lock
│   ├── src/store.js        account metadata + PIN hash (no passwords)
│   ├── src/sync.js         Drive-folder sync: merge by id + updatedAt
│   ├── src/update.js       auto-update check + installer download
│   ├── src/presets.js      service presets
│   ├── src/renderer/       sidebar + toolbar UI
│   └── test/               isolation-test.js, ui-test.js
├── android/                Kotlin + GeckoView app
│   └── app/src/main/java/com/multiaccountmanager/app/
│       ├── MainActivity.kt account list + per-account GeckoSession
│       ├── Accounts.kt     presets, account model, SharedPreferences store
│       └── Sync.kt         Drive-folder sync via Storage Access Framework
├── docs/                   screenshots from the UI test
└── .github/workflows/build.yml   APK + EXE builds (unrun)
```
