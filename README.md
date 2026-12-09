<div align="center">

<img src="docs/apps.png" alt="Gmail, Google Calendar, Google Tasks, Google Keep, Google Messages, Tidal, Apple Music, Messenger" width="864">

# Electron Apps

**Turn any web app into a real desktop app — on macOS and Linux.**

Own icon. Own taskbar identity. A separate isolated window per account. Native notification
banners. No browser required. Even Google sign-in works, which most wrappers can't manage.

Ships with a set of apps ready to go; **[adding your own is one line](#add--change-a-service)**.

<p>
<a href="https://dl.circleci.com/status-badge/redirect/gh/mtharpe/electron-apps/tree/main"><img alt="CircleCI" src="https://dl.circleci.com/status-badge/img/gh/mtharpe/electron-apps/tree/main.svg?style=svg"></a>
<img alt="Platform: macOS and Linux" src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux-informational">
<img alt="Electron 42 (castlabs ECS)" src="https://img.shields.io/badge/Electron-42%20ECS-47848F?logo=electron&logoColor=white">
<img alt="Widevine DRM supported" src="https://img.shields.io/badge/Widevine-supported-informational">
<img alt="No dependencies beyond Node" src="https://img.shields.io/badge/runtime%20deps-none-success">
<img alt="License MIT" src="https://img.shields.io/badge/license-MIT-green">
</p>

<sub>Not affiliated with or endorsed by any of the services it wraps.</sub>

</div>

---

## Included apps

These ship configured out of the box. They are a starting set, not the point — anything
with a URL can be an app here.

Tidal and Apple Music are the ones that earn the Electron fork: neither has an official
Linux client, and both are **Widevine-protected**, which stock Electron cannot play at all.
See [DRM / protected content](#drm--protected-content).

|  | App | Opens | Install name |
|:--:|---|---|---|
| <img src="docs/icons/gmail.png" width="40"> | **Gmail** | `mail.google.com` | `gmail` |
| <img src="docs/icons/google-calendar.png" width="40"> | **Google Calendar** | `calendar.google.com` | `google-calendar` |
| <img src="docs/icons/google-tasks.png" width="40"> | **Google Tasks** | `tasks.google.com` | `google-tasks` |
| <img src="docs/icons/google-keep.png" width="40"> | **Google Keep** | `keep.google.com` | `google-keep` |
| <img src="docs/icons/google-messages.png" width="40"> | **Google Messages** | `messages.google.com` | `google-messages` |
| <img src="docs/icons/tidal.png" width="40"> | **Tidal** | `listen.tidal.com` | `tidal` |
| <img src="docs/icons/apple-music.png" width="40"> | **Apple Music** | `music.apple.com` | `apple-music` |
| <img src="docs/icons/messenger.png" width="40"> | **Messenger** | `facebook.com/messages` | `messenger` |

Install all of them, **[just the ones you want](#choosing-which-apps-to-install)**, or none
of them — **[add your own](#add--change-a-service)** and build only that.

---

## Why this exists

A browser PWA is still the browser: it lives in a browser profile, dies when you sign out of
that profile, and gives you one account per profile. A plain
[Nativefier](https://github.com/nativefier/nativefier) wrapper gets you a standalone app,
but one that sites can detect as an embedded browser — Google, for instance, refuses to
sign you in at all: *"This browser or app may not be secure."*

This fixes both. Most web apps need nothing beyond a URL and an icon; the machinery below
exists for the ones that fight back.

|  | Browser PWA | Nativefier | **This** |
|---|:--:|:--:|:--:|
| Independent of your browser | ❌ | ✅ | ✅ |
| Sign-in works even on Google | ✅ | ❌ | ✅ |
| Several accounts, isolated, side by side | ❌ | ❌ | ✅ |
| Native notification banners | ✅ | ⚠️ | ✅ |
| Own taskbar / Dock identity | ⚠️ | ✅ | ✅ |
| Corporate SSO (Okta, Entra, …) completes in-app | ✅ | ❌ | ✅ |
| Links open in your real browser, right profile | ❌ | ❌ | ✅ |

---

## Quick start

```bash
git clone https://github.com/mtharpe/electron-apps.git
cd electron-apps
./build.sh          # macOS; on Linux this dispatches to ./build-linux.sh
```

It checks its prerequisites, asks which apps you want, builds them, and installs them.
That's the whole setup — there is nothing to configure first.

> **Requirements** — checked before every build, and offered for install if missing
> **Both** — Node.js **22.12+** and npm, `curl`, `python3`.
> **macOS** — Xcode command line tools (for `codesign`; not checked — `xcode-select --install`).
> Missing tools above are offered through Homebrew.
> **Linux** — a notification daemon (GNOME, KDE, …) and `libnotify`; missing tools are offered
> through `apt`, `dnf`, `zypper` or `pacman`.
> Optional: `rsvg-convert` (themed SVG icons), a keyring client for
> [single sign-on](#single-sign-on-across-the-apps), and ImageMagick **or** python3-Pillow for
> the icon-size ladder.
>
> The installer **asks before installing anything** and never uses `sudo` silently.
> `INSTALL_PREREQS=1` says yes up front (for scripts), `INSTALL_PREREQS=0` never installs.
> On an image-based distro (Silverblue, Vanilla OS, …) it prints the exact
> `rpm-ostree` / `abroot` command instead, since layering a package there needs a reboot.
> Node itself is never offered: distro packages usually lag behind what the build needs, so
> get a current one from [nodejs.org](https://nodejs.org) or nvm.

---

## Features

<table>
<tr>
<td width="50%" valign="top">

**Real apps, not tabs**
Own icon, own Dock tile / taskbar entry, own app-switcher entry — not "Google Chrome". On
Linux each app gets its own `WM_CLASS`, so they never collapse into one taskbar group.

</td>
<td width="50%" valign="top">

**Even hostile sign-ins work**
A stealth layer makes the embedded Chromium indistinguishable from stock desktop Chrome,
defeating embedded-browser login blocks — Google's included.

</td>
</tr>
<tr>
<td valign="top">

**Multiple accounts, truly isolated — signed in once**
Every window has its own persistent session and cookie jar, so each can be a different
account on the same service. Sign into an account in one app and the others adopt that
session, so it's one login per account, not one per app. See
[Single sign-on across the apps](#single-sign-on-across-the-apps).

</td>
<td valign="top">

**Enterprise SSO completes in-app**
Workspace sign-in that redirects to Okta, Entra, Ping, Duo and friends finishes inside the
app, even when the IdP opens a popup. Vanity domains configurable without a rebuild.

</td>
</tr>
<tr>
<td valign="top">

**Links land in the right browser — and profile**
Links that leave the app open in your real browser, and each account window can be pinned to
a Chrome profile so work links open in your work profile.

</td>
<td valign="top">

**Native notifications**
Calendar reminders and new-mail alerts arrive as real banners, correctly attributed to the
app with its own icon.

</td>
</tr>
<tr>
<td valign="top">

**Follows your desktop**
Light/dark window chrome tracks the system setting (with a manual override), and the
installed icons follow **your icon theme**, not this repo's artwork.

</td>
<td valign="top">

**Stays out of the way**
Maximized on launch, one instance per app, background windows never throttled, and windows
recover on their own from a failed load or a wake-from-sleep with no network yet.

</td>
</tr>
<tr>
<td valign="top">

**Gmail behaves like a mail client**
**Delete** deletes the highlighted conversation — in every account, whatever Gmail's own
keyboard-shortcut setting — and Gmail can be your desktop's `mailto:` handler, composing in a
window of its own. See [Gmail extras](#gmail-extras).

</td>
<td valign="top">

**Sets itself up**
The installer checks for what it needs and offers to install anything missing through your
system's package manager — asking first. Links still reach your browser on image-based
distros where it is a Flatpak and there is no `xdg-open`.

</td>
</tr>
</table>

---

## Install / Build

### Choosing which apps to install

This is one person's set of apps and you probably don't want all of it. Run the installer
with no arguments and it asks:

```
Which apps do you want to install?

    1) Gmail
    2) Google Calendar
    3) Google Tasks
    4) Google Keep
    5) Google Messages
    6) Tidal
    7) Apple Music
    8) Messenger

Numbers ("1 3"), names ("gmail keep"), or press Enter for all:
```

Or name them up front and skip the prompt. An app answers to its short key, its slug, or
its full name, in any case:

```bash
./build-linux.sh gmail keep          # just these two
./build-linux.sh "Google Keep"       # same app, long name
./build-linux.sh --all               # everything, no prompt
./build-linux.sh --list              # show the available names and what each one opens
```

Installing a subset leaves any app you already installed alone, so you can add one later
without rebuilding the rest. With no terminal attached (CI, a pipe) the prompt is skipped
and everything is built, so scripted builds don't hang waiting for an answer.

**Adding your own:** `services.conf` is the catalogue both installers read. Append a line
and drop a matching icon in `icons/` — nothing else needs to change.

### macOS

`build.sh` will, on first run:

1. `npm install` the build deps (`electron`, `@electron/packager`),
2. package each selected service into a `.app`,
3. copy them to `~/Applications`,
4. ad-hoc code-sign each app (so macOS attributes notifications correctly).

Launch them from `~/Applications`, Spotlight, or Launchpad. Pin to the Dock via
right-click → **Options → Keep in Dock**.

### Linux

`./build-linux.sh` packages each service and installs it entirely under `$PREFIX`
(default `~/.local`) — no root, nothing outside your home:

| Path | What |
|---|---|
| `~/.local/lib/<slug>/` | the packaged Electron app |
| `~/.local/bin/<slug>` | launcher symlink (run `gmail`, `google-calendar`, …) |
| `~/.local/share/applications/<slug>.desktop` | app-menu entry |
| `~/.local/share/icons/hicolor/*/apps/<slug>.png` | icons, 16px→512px |

Launch from your desktop's app menu, or run any app by its install name (`gmail`,
`google-calendar`, `apple-music`, … — see [Included apps](#included-apps)) from a shell.

```bash
./build-linux.sh                   # pick from the menu (see above)
./build-linux.sh gmail keep        # or name the apps outright
PREFIX=/some/where ./build-linux.sh
ARCH=arm64 ./build-linux.sh        # defaults to the host architecture
./build-linux.sh --uninstall       # remove every app, launcher and icon it installed
./build-linux.sh --uninstall keep  # remove just that one
```

`--uninstall` deliberately leaves your signed-in sessions
(`~/.config/<App Name>/`) alone, so a rebuild doesn't cost you every login. With no names
it removes everything — it does **not** prompt, because that is what someone typing
`--uninstall` is asking for.

#### Icons follow your icon theme

If your icon theme has its own artwork for one of these apps, that is what you get.

The app-menu and dash icons come free: the `.desktop` file says `Icon=google-keep` — a
*name*, which the desktop resolves through your active theme. Themes like Papirus, Colloid
and Numix already ship icons under exactly these names.

The one place that could not follow the theme was the icon Electron hands to the
notification daemon and the window manager, because that is a **file path**, not a name.
The installer now resolves it at install time: it reads your active icon theme (GNOME via
gsettings, KDE via `kdeglobals`), walks the theme's `Inherits` chain the way the
freedesktop spec says to, and bakes the winner in — rasterising SVG to a 256px PNG, since
Electron cannot load SVG. The build prints what it chose:

```
==> Icon theme: Colloid-Dark
==> Building Google Keep
    icon: Colloid-Dark (google-keep.svg)
```

If your theme has nothing for an app, the chain ends at `hicolor` and you get this repo's
bundled icon — which is why the bundled icons are still installed into `hicolor` even when
your theme wins. That fallback has to stay: switch to a theme that has never heard of these
apps and it is the only thing standing between you and a blank icon.

##### When your theme has no icon for an app

Themes only cover apps they know about. Tidal is a good example: Colloid ships nothing for
it, so the lookup falls through to `hicolor` and you get this repo's copy of Tidal's own
artwork — correct, but visibly not part of the icon set around it.

`icons/theme/<Theme>/` holds icons authored to match a specific theme, for exactly that
case. They are **not** installed by the build, because writing into somebody else's icon
theme is not the installer's business. Copy one in yourself:

```bash
cp icons/theme/Colloid/tidal.svg ~/.local/share/icons/Colloid-Light/apps/scalable/
gtk-update-icon-cache -qtf ~/.local/share/icons/Colloid-Dark
./build-linux.sh tidal        # so the notification icon picks it up too
```

Note the destination is **Colloid-Light** even when you run Colloid-Dark: the dark variant
symlinks `apps/scalable` at its light sibling, so that is the real location and writing
there covers both.

Re-run this after updating or reinstalling the theme — a theme update overwrites its own
directory and takes the added icon with it.

Nothing here is specific to any one theme — the installer reads whatever the machine is set
to, per install. On a box with no theme icons for these apps every one falls back to
`hicolor` and the build says so:

```
==> Icon theme: Adwaita
==> Building Google Tasks
    icon: hicolor (google-tasks.png)
```

Override the detection with `ICON_THEME` to build against a theme other than the active
one — handy for installing to someone else's setup, or previewing a theme without
switching to it:

```bash
ICON_THEME=Papirus-Dark ./build-linux.sh
```

Because this is resolved at **install** time, changing your icon theme later updates the
menu and dash icons immediately, but not the notification icon — rerun the installer to
pick that up.

---

## Usage

### Multiple accounts (one window per account)
- The app opens with **Account 1**.
- **⌘N** (or **Accounts → New Account Window**, or `⌘1`–`⌘6`) opens a new window with a
  **fully isolated session** — sign a different Google account into each. Logins persist
  per slot across restarts.
- Each app keeps its own session store, but you still sign each account in only once —
  [single sign-on](#single-sign-on-across-the-apps) shares an established login between the
  apps.

### Single sign-on across the apps
The apps keep isolated sessions on purpose — that's what lets each window be a different
account — but it also meant signing into the *same* account once per app: five Google apps
times three accounts is fifteen logins, each with 2FA.

So an established session is shared. Sign into an account in one app, and when another app
opens a slot for that same account it adopts the session and comes up already authenticated.
One login per account.

What is and isn't shared:

- **Only an established Google web session**, and only its auth cookies — nothing else in the
  jar, no other site's cookies, no local data.
- **Keyed by the signed-in email, not the slot number.** A slot accidentally signed into the
  wrong account can't log a matching slot elsewhere out of the right one — an app only ever
  adopts a session for the identity that slot is meant to be.
- **Encrypted at rest** (AES-256-GCM) under a key kept in your OS keyring, never in a file.
  It doesn't assume a particular keyring: it tries the ones it knows — libsecret / GNOME
  Keyring (through `secret-tool`, or through python3's libsecret bindings where the
  `secret-tool` command isn't installed, as on Vanilla OS), KDE Wallet, macOS Keychain — and
  confirms one actually works with a real store-and-read-back before trusting it. If none
  works on your machine the feature disables itself and nothing is ever written unencrypted —
  each app just signs in on its own. The startup log says which keyring it used or why it's
  off: `journalctl --user | grep session-sync` on Linux.
- **One key for all the apps**, even when they all start at once on a machine that has none
  yet: creating the key is serialised, so the apps never end up each encrypting with a key
  only they hold.

This does **not** create sessions, bypass 2FA, or read anything outside these apps. It moves
an already-authenticated session between your own apps on your own machine. It also can't
help with the *first* sign-in for an account — you still do that once, however you normally
would.

The shared store lives at `~/.config/electron-apps/sessions/` (Linux) /
`~/Library/Application Support/electron-apps/sessions/` (macOS), one encrypted file per
account, named by a hash of the email.

### Notifications
- Turn on the service's own desktop notifications (e.g. Google Calendar → ⚙ Settings →
  **Notification settings → Desktop notifications**). Calendar only fires reminders while
  a Calendar view is open — which for these apps means keeping the window open.
- Test via **Help → Send Test Notification in 5s** (then click away).
- Clicking a notification brings forward the window it came from — Account 2's notification
  raises Account 2's window — and, where the page handles the click, opens the item itself.
- **Messenger** gets its notifications from `scripts/messenger.js`, not from Facebook. Facebook
  sends message notifications only as web push, which Electron cannot receive (no push
  service), so the script watches the chat list and notifies when an unread conversation
  gets a new message while the window is not focused. Clicking opens that conversation.
  Muted conversations are not distinguished from the rest.

**macOS**
- Banners are hidden while the posting app is **frontmost** — alerts show while you're in
  another app.
- For reminders that **persist** on screen, set
  **System Settings → Notifications → \<app\> → Alert style → Alerts**.

**Linux**
- Notifications carry the app's own name and icon, and are tagged with a `desktop-entry`
  hint matching the installed `.desktop` file — so your desktop attributes them to the
  right app and gives each one its own entry in the notification settings.
- Reminders posted by the page (what Google Calendar does) are delivered. There is one
  gap, described under [Notification paths on Linux](#notification-paths-on-linux).

### Keyboard shortcuts
`⌘` on macOS, `Ctrl` on Linux.

| Shortcut | Action |
|---|---|
| `⌘/Ctrl + N` | New isolated account window |
| `⌘/Ctrl + 1`–`6` | Open/focus Account 1–6 |
| `⌘/Ctrl + ,` | Configure accounts (names + Chrome profiles) |
| `⌘/Ctrl + R` / `⇧ + …R` | Reload / force reload |
| `⌘/Ctrl + +` / `-` / `0` | Zoom in / out / reset |
| `⌥⌘I` / `Ctrl+Shift+I` | Toggle DevTools |

### Gmail extras

**Delete deletes.** Press **Delete** and the conversation you have open, or the ones you
have checked, go to the Trash, like in a desktop mail client. It presses Gmail's own Delete
button, so it works in every account regardless of Gmail's per-account **Keyboard
shortcuts** setting; with shortcuts on, it also deletes the conversation under the `j`/`k`
cursor. Anywhere you can type — the search box, a reply, a compose window — Delete edits
text exactly as before.

**Gmail as your mail app.** Gmail registers itself (Linux) as a handler for `mailto:` links.
Make it the default and every email link on your desktop opens a compose window in the app:

```bash
gio mime x-scheme-handler/mailto gmail.desktop
```

A link from the desktop — or from any of the other apps — composes as **Account 1**; a
`mailto:` link clicked inside Gmail stays in the account it came from. macOS doesn't
register the handler yet.

---

## How it works

Each app is a thin [Electron](https://www.electronjs.org/) wrapper around one URL, built
with [`@electron/packager`](https://github.com/electron/packager). Everything below is what
turns that into something that behaves like a native app — and, where a site actively
resists being embedded, something it will actually sign you into.

| File | Role |
|---|---|
| `main.js` | Entry point: creates the per-account windows, wires the modules below together, owns the app lifecycle and the single-instance lock. |
| `lib/chromium.js` | Chrome User-Agent + matching `Sec-CH-UA` headers, permission grants, the sandboxed renderer preferences, the Widevine wait. |
| `lib/routing.js` | Whether a URL loads in-app or opens in your browser, and how it gets there: **external-link routing** (every window), **enterprise-SSO routing**, **Chrome profile routing**, Flatpak browsers. |
| `lib/accounts.js` | Account slots: names, Chrome profile mappings, the shared `accounts.json`. |
| `lib/handlers.js` | Link schemes an app takes over (`mailto:` for Gmail), from `services.conf`. |
| `lib/notifications.js` | Native banners and the **notification mirror** IPC handler. |
| `lib/recovery.js` | Retry after a failed load; reload after wake-from-sleep. |
| `lib/page-tweaks.js` | Per-page adjustments: **per-app CSS and scripts**, **per-account window titles**, the right-click / spell-check menu. |
| `lib/theme.js`, `lib/menu.js` | Light/dark following the desktop; the application menu. |
| `lib/config.js`, `lib/util.js`, `lib/window-registry.js` | This app's identity (from `app-config.json`), shared helpers, the slot → window map. |
| `session-sync.js` | **Single sign-on**: shares an established session between the apps, encrypted, keyed by email. |
| `preload.js` | Runs in the page's main world; the **stealth layer** + the client-side **notification mirror**. |
| `accounts.html` / `accounts-preload.js` | The **Configure Accounts…** window and its context-isolated bridge (load / save / close, nothing else). |
| `styles/<slug>.css`, `scripts/<slug>.js` | Optional per-app stylesheet and page script, e.g. `styles/gmail.css`, `scripts/gmail.js`, `scripts/messenger.js`. |
| `services.conf` | The service list (`name \| icon \| url \| bundle-id \| categories \| related \| drm \| paths \| handlers`, the last four optional), shared by both build scripts so they can't drift. |
| `select-services.sh` | Turns what the user asked for — names, menu numbers, `--all`, or nothing — into the set of services to build. Shared by both installers so they accept the same names. |
| `prereqs.sh` | Checks the build's prerequisites and offers to install what's missing. Shared by both installers. |
| `build.sh` | macOS: builds/installs/signs every app in `services.conf`. Builds for the host arch (or `ARCH=universal`). On Linux it hands off to `build-linux.sh`. |
| `build-linux.sh` | Linux: packages each service, installs under `$PREFIX`, writes `.desktop` files and the icon ladder, registers with the desktop. Also `--uninstall`. |
| `icons/` | 1024px `.icns` app icons (macOS). |
| `icons/png/` | PNGs extracted from those `.icns` files, used by the Linux build. Regenerated automatically if missing. |
| `icons/theme/<Theme>/` | Icons drawn to match a specific icon theme, for apps it has nothing for. Copied in by hand. |
| `docs/` | Images used by this README (the icon strip and the per-app icons), made from `icons/png/`. |

### DRM / protected content

Some services will not play in a stock Electron at all. Tidal and Apple Music are the
examples here (both set `drm` in `services.conf`): their audio is Widevine-protected, and
stock Electron ships no Content Decryption Module, so playback is impossible rather than
merely degraded. Measured in stock Electron:

```
com.widevine.alpha        NotSupportedError: Unsupported keySystem
org.w3.clearkey           SUPPORTED          (built in, and no use to Tidal)
com.microsoft.playready   NotSupportedError
```

So `package.json` pins Electron to
[castlabs' Electron for Content Security](https://github.com/castlabs/electron-releases) — a
drop-in fork at the **same Electron version** (`v42.8.0+wvcus` against upstream `42.8.0`), so
every other app runs on an identical Chromium. It installs the Widevine CDM on first launch,
after which `com.widevine.alpha` is supported and `createMediaKeys()` succeeds.

Two consequences worth knowing:

- **Windows wait for the CDM.** A renderer created before it is ready never gets one, so it
  would silently fail to play for its whole life. The wait is bounded (15s) — a machine that
  wakes with no network opens its windows anyway rather than showing nothing, and logs
  `[recovery] widevine not ready`.
- **The build downloads Electron from the fork itself.** The official releases have no
  `+wvcus` tag, so the scripts fetch castlabs' zip once into a cache
  (`~/Library/Caches/electron-apps` on macOS, `~/.cache/electron-apps` on Linux) and hand
  it to the packager — nothing to configure. For an internal mirror, set `ELECTRON_ZIP_URL`
  (full URL) or `ELECTRON_MIRROR` (base URL); `ELECTRON_ZIP_DIR` moves the cache. For the
  same reason the build runs a bare `npm install` — naming `electron` explicitly would pull
  stock Electron from the registry and quietly break DRM playback.

Nothing else changes. If you build only the Google apps you will never notice any of this.

### Getting past Google's login block
Spoofing the User-Agent alone (what plain Nativefier does) is **not** enough — Google also
inspects JavaScript signals. `preload.js` therefore patches, in the page itself:
- `navigator.userAgentData` → Chrome brands (no "Electron"),
- `navigator.webdriver` → `false`,
- `window.chrome` → fleshed out like real Chrome,
- removes Electron/Node globals,

while `main.js` forces a Chrome **User-Agent + matching `Sec-CH-UA` client-hint headers**
on every request. Together these make the embedded Chromium indistinguishable from stock
Chrome at sign-in.

The spoof always claims the **host** platform — `Macintosh; Intel Mac OS X` on macOS,
`X11; Linux x86_64` on Linux — and `preload.js` derives `navigator.platform`,
`userAgentData.platform`, `architecture` and `platformVersion` from the same source. A
client claiming macOS while running on Linux would contradict the rest of its fingerprint,
and self-inconsistency is exactly what the "browser may not be secure" check looks for.
(The Linux values were checked field-by-field against the real Chrome on the same machine.)

### Native notifications
Google's web notifications don't all reach the desktop on their own. So `preload.js`
intercepts them and forwards a copy over IPC (`mirror-notification`) to `main.js`, which
posts it through Electron's native main-process `Notification` — the path that reliably
renders a banner.

**Which** notifications get mirrored is platform-specific, because the two platforms drop
different ones. Mirroring a notification the platform *already* delivers doesn't fail
safely — it shows the user two identical banners.

#### Notification paths on Linux
Measured on Electron 42 by watching the desktop notification bus (`org.freedesktop.Notifications`)
while firing each kind of notification:

| How the notification is posted | Electron delivers it? | What this app does |
|---|---|---|
| `new Notification(...)` from the page | ✅ yes | leave it alone — mirroring it would double every banner |
| `registration.showNotification(...)` called by the page | ❌ never | mirrored by `preload.js` |
| `showNotification(...)` from **inside** a service worker | ❌ never | **not covered** — see below |

The third row is a genuine limitation, not an oversight. Electron doesn't display
persistent notifications on Linux (the promise resolves and nothing appears), and the
worker's own scope can't be patched from the app: Electron's service-worker preload
scripts run in a *separate realm*, so a hook installed there doesn't affect the worker's
own calls — verified, the worker still sees the original `showNotification`.

In practice **Google Calendar reminders are unaffected**: Calendar only fires reminders
while a Calendar view is open, and posts them from the page, which the first two rows
cover. The gap only bites a notification pushed to a worker with no page driving it.

**Web push never arrives.** Electron has no push service: `pushManager.subscribe()` rejects with
*"Registration failed - push service not available"*. A site that notifies only through push
(Facebook/Messenger) shows nothing, whatever its settings say. The workaround is a per-app
script that watches the page itself — `scripts/messenger.js`.

On macOS the mirror keeps its original, field-tested behaviour (page-level notifications
are mirrored); none of the Linux tuning changes it.

### Sandboxed renderer
Windows run with `contextIsolation: false` (so the stealth preload can patch the page's
main world) **and `sandbox: true`**. The sandbox matters beyond security: with *both* off,
Google Calendar's live-data channel (`signaler-pa.clients6.google.com`) intermittently
failed for **secondary** multi-login accounts — the "Could not load the data" error on
Workspace calendars. A sandboxed preload still patches the main world and still reaches
`ipcRenderer` (via `require('electron')`) for the notification mirror, so nothing is lost.

### Enterprise SSO routing
Most navigation to non-Google hosts opens in your real browser, but `main.js` keeps known
**identity-provider** hosts (Okta, Entra, Ping, OneLogin, Duo, Auth0, JumpCloud, CyberArk,
plus any you configure) **in-app, in the same session**, including when the IdP opens in a
popup — so corporate sign-in can complete and hand back to Google. Host matching is
suffix-based, so lookalikes (`okta.com.evil.com`) are correctly treated as external.

### External link routing
Links that leave Google (links inside emails, Calendar event details, etc.) open in your
real browser — Google Chrome, falling back to the system default. First-party Google UI
(compose pop-outs, sign-in) and recognized SSO popups stay **in-app, in the same session**.
This router is attached globally via `web-contents-created`, so it covers **every** window —
including the secondary account windows that Gmail/Calendar's account switcher opens. (It used
to be attached only to the first window, so links clicked in a second account's window opened
a dead in-app window instead of the browser.) Allowed in-app child windows inherit the opener's
per-account session, so they stay in the right cookie jar.

macOS finds Chrome by bundle name (`open -a "Google Chrome"`). Linux has no such lookup, so
the app probes once at startup for `google-chrome`, `chromium`, `brave-browser` and friends
— on `PATH`, and as **Flatpaks** (`com.google.Chrome`, `org.chromium.Chromium`, …) in the
Flatpak export directories, which a desktop-launched app doesn't have on its `PATH`. If none
is found it falls back to your default browser through `xdg-open`, or `gio open` where there
is no `xdg-open` (image-based distros such as Vanilla OS ship without it). Set
**`ELECTRON_APPS_BROWSER`** to a command or absolute path to override the probe on either
platform.

**Sign-in links stay in the window.** A signed-out window doesn't always land on a sign-in
page: Calendar in a fresh account slot lands on Google's Calendar marketing page, whose
**Sign in** button opens in a new tab. The app keeps any such link — one clicked on a page
outside the app that leads back into it — in the same window, so you don't end up with a
second window holding the signed-in app and the first stuck on the landing page. Popups that
a page opens itself (how SSO providers report back) are left as popups.

> **Renamed.** `ELECTRON_APPS_BROWSER` and `ELECTRON_APPS_AUTH_DOMAINS` were
> `GOOGLE_APP_BROWSER` and `GOOGLE_APP_AUTH_DOMAINS` until this project stopped being a
> Google-only one. The old names still work — they are read when the new name is unset — so
> an existing shell profile keeps working. Prefer the new spelling; the fallback will go
> away eventually.

### Chrome profile routing
`google-chrome <url>` drops the link into whichever profile window Chrome currently has
focused, which is rarely the one the link belongs to. Chrome takes `--profile-directory=<dir>`
to pick the target explicitly, so each account slot can be pinned to one.

The mapping is keyed by **slot number**, not by email: the slot owns the cookie jar
(`persist:account-N`), it exists before any page has loaded, and it survives a window being
signed into a different account. The originating slot is recovered from the session partition
at click time, so links clicked in the secondary windows the account switcher opens route to
the same profile as their parent.

Unmapped slots (**Auto**) match themselves: Chrome records every profile's directory, display
name and signed-in address in `Local State`, and the app reads the signed-in address out of
each account window's Google Account button. Same address → that profile. The detected address
is cached in `accounts.json`, so the mapping is already known at the next launch, before any
page has painted. A slot pinned to a profile that Chrome no longer has falls back to auto
rather than routing to a profile Chrome would then invent, and **None** hands the URL over
bare (the old focused-window behaviour). The flag is only ever passed to a Chromium-family
browser — Firefox would treat it as a URL.

### Renaming accounts
**Accounts → Configure Accounts…** (`Ctrl+,` / `⌘,`) opens a window with a name field and a
Chrome profile dropdown per slot. A name set here
outranks the page-derived title below. Leave it blank and a mapped slot takes its Chrome
profile's own name, which is the point of the mapping — the two stay consistent without
typing anything.

Names and mappings are **shared by all the apps** (`~/.config/electron-apps/accounts.json`,
or `~/Library/Application Support/electron-apps/` on macOS) — "Account 2 is Work" is
a fact about your accounts, not about Gmail-the-app, so you name them once. Only the
labels and the routing are shared; the sessions stay isolated per app exactly as before. Each
app watches the file, so a name set in Gmail reaches a running Calendar without restarting it,
and saves write only the slots that changed so one app can't revert another's edit.

Two older locations are merged in on first run, gaps only — anything already in the shared
file was set later and wins. This app's pre-sharing `<userData>/accounts.json` is renamed to
`accounts.json.migrated` once folded in. The older shared directory
(`google-standalone-apps/`, from when every app here was a Google app) is **not** renamed
away: apps are installed individually, so rebuilding one of them must not strand the rest.
It stops being consulted once every app has been rebuilt, and can be deleted then.

Unlike the account windows, this window is an ordinary hardened renderer
(`contextIsolation: true`, `sandbox: true`) with its own preload exposing exactly three
calls — the stealth preferences exist for Google's sign-in gate and have no business here.
Saved values are validated in the main process rather than trusted, since `ipcMain` handlers
are reachable from any renderer.

### Desktop integration on Linux
Each service is installed under its own **slug** (`gmail`, `google-calendar`, …), and that
one string is used as the executable name, the launcher symlink, the `.desktop` **filename**,
the icon name and the window's `WM_CLASS` — so they all line up by construction:

- **`WM_CLASS`** comes from `package.json`'s `productName`, which the build bakes in per
  service. It is *not* taken from the executable name, `app.setName()`, or Chromium's
  `--class` switch — all of which are applied too late to affect it. Without this every
  app would share one `WM_CLASS` and every app would collapse into a single taskbar
  icon that no `.desktop` file could match.
- **Notification identity** comes from the `desktop-entry` hint Electron derives from the
  same name, which is why the `.desktop` filename has to match the slug too. Rename one
  without the other and notifications quietly lose their icon and their entry in the
  desktop's notification settings.

### Per-account window titles
A name set in **Configure Accounts…** (or inherited from the mapped Chrome profile) wins.
With neither, a global `web-contents-created` hook titles each window with the account/org name and
re-applies it on every load (suppressing Google's own long page title). Gmail & Calendar
expose the org name in their page title (*Acme Corp*, *Google Calendar*, …); **Keep**
and **Tasks** have no org name in their titles, so they fall back to the signed-in **email**
read off the account avatar; **Messages** exposes neither, so it keeps its page title.

### Per-app CSS
Any app can carry its own stylesheet. Two optional sources are concatenated and injected on
every document load, in every window (including the ones an account switcher opens):

| Source | Who owns it |
|---|---|
| `styles/<slug>.css` | shipped with the app, in this repo |
| `<userData>/custom.css` | yours — a rebuild never overwrites it |

Only pages on the **app's own host** are styled, so a rule written for Gmail can't run on
the sign-in page or an SSO provider's. It is injected as a stylesheet rather than an inline
style, so it survives the page re-rendering.

The one shipped example is `styles/gmail.css`, which hides Workspace Gmail's left
**Mail/Chat/Meet/Spaces** app-rail so every account matches the clean personal-Gmail layout.
It targets the rail via `:has()` anchored on the buttons' stable `aria-label`s, not Gmail's
churning class names.

To restyle any app without touching this repo, drop a `custom.css` in its config directory
(`~/.config/<App Name>/` on Linux, `~/Library/Application Support/<App Name>/` on macOS) and
restart it.

### Per-app scripts
For what a stylesheet can't do, `scripts/<slug>.js` runs in the page on the same terms —
the app's own host only, every window, once per page load. There is no user-supplied
counterpart: unlike CSS, a script runs with the full reach of your signed-in session, so
only scripts shipped in this repo are loaded.

The shipped example is `scripts/gmail.js`, which makes **Delete** delete — see
[Gmail extras](#gmail-extras).

---

## Configuration

### Add / change a service
Nothing here is Google-specific. Any URL can be an app — append a line to **`services.conf`**
(`name | icon | url | bundle-id | categories`, plus the optional `related | drm | paths |
handlers` fields described at the top of that file), drop in an icon, and build it:

```bash
# services.conf
"Linear|linear|https://linear.app/|com.example.linearapp|Development;ProjectManagement;"
```

```bash
./build-linux.sh linear      # build just the new one; other installed apps are untouched
```

`services.conf` is shared by both build scripts, so a service added there appears on both
platforms. Supply `icons/<name>.icns` — the Linux build extracts the PNG it needs from it
automatically, so one file covers both. A PNG alone (`icons/png/<name>.png`) works for the
Linux build only; the macOS build uses the `.icns` and does not convert a PNG.

One thing to get right: **point at the standalone page a human would use**, not an embedded
variant meant to live in an iframe inside another product. Those render as stripped-down
panels when loaded on their own and can't theme themselves, because they expect a parent
frame to drive them. This repo shipped exactly that bug for Tasks — see the note in
[`CLAUDE.md`](./CLAUDE.md#adding-an-app).

The last field is the [freedesktop category
list](https://specifications.freedesktop.org/menu-spec/latest/apa.html) used for the Linux
app-menu entry; macOS ignores it.

### Spoofed Chrome version
The spoofed Chrome major is derived automatically from the real bundled Chromium
(`process.versions.chrome`) in both `main.js` (`CHROME_MAJOR`) and `preload.js` (`V`), so it
can never lag the engine. If Google ever rejects the version as too old (symptom: Calendar
shows *"Could not load the data"*, or sign-in misbehaves), bump `electron` in
`package.json` and rebuild — the spoofed version follows automatically.

### Enterprise SSO / third-party login (Okta, Microsoft Entra, …)
Corporate Google Workspace sign-in usually redirects to a company identity provider — often
in a popup. Those popups are kept **in-app, in the same session**, so the SSO flow completes
and hands control back to Google (pushing them out to the external browser would break the
login). The major IdPs are recognized out of the box: **Okta, Microsoft Entra ID / Azure AD,
Ping Identity, OneLogin, Duo, Auth0, JumpCloud, CyberArk**.

Anyone can open a tenant on those domains (`evil.okta.com`), so a built-in IdP is kept in-app
only when a **sign-in page** sends you there: accounts.google.com, Google's Workspace SSO pages
(`www.google.com/a/…`), another IdP's page, or the app's own login page — a host such as
`login.`/`auth.`/`sso.`/`id.`, or a first path segment such as `/login`, `/signin`, `/sso`,
`/auth`, `/oauth`, `/session`. A link to one clicked inside an email or a message opens in your
real browser. If your app hands off to its IdP from anywhere else (straight from its main page,
say), add your tenant's host — `acme.okta.com`, not `okta.com` — the same way as a vanity
domain below; hosts you add are kept in-app wherever the link comes from.

If your company hosts SSO on a **vanity domain** (e.g. `login.example.com`) that isn't one of
those, add it — no rebuild needed — by either:
- setting `ELECTRON_APPS_AUTH_DOMAINS` (comma/space-separated suffixes) in the app's
  environment, or
- creating a JSON array at the app's config dir, e.g.
  ```json
  ["login.example.com", "sso.example.com"]
  ```
  | Platform | Path |
  |---|---|
  | macOS | `~/Library/Application Support/<App Name>/auth-domains.json` |
  | Linux | `~/.config/<App Name>/auth-domains.json` |

Suffixes are matched against the host and its subdomains; lookalikes like `okta.com.evil.com`
are correctly treated as external.

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| "This browser or app may not be secure" at sign-in | The stealth layer should handle it; if it regresses, bump the Chrome version (above). |
| Calendar: "Could not load the data" on a **Workspace** calendar | Fixed by the sandboxed renderer (secondary multi-login accounts no longer fail). If it ever recurs: `⌘R` to reload (windows also auto-reload on wake); if it happens on *first* load for everyone, the bundled Chromium may be too old — bump `electron` in `package.json` and rebuild. |
| Gmail still shows the Mail/Chat/Meet left rail | Make sure you relaunched the rebuilt app (⌘Q first). The hider keys off the buttons' `aria-label`s; if a Gmail redesign changes them it'll quietly stop matching — open an issue / update the selectors in `styles/gmail.css`. |
| Gmail: **Delete** does nothing | Relaunch the rebuilt app. Delete acts on the conversation that is open or checked; with nothing open or checked there is nothing to delete unless Gmail's keyboard shortcuts are on (then it takes the `j`/`k` cursor's conversation). It deliberately does nothing while you're typing in a field. |
| Signed into an account in one app, but another app still asks | Single sign-on needs a working keyring. On Linux, `journalctl --user \| grep session-sync`: `ready (keyring: …)` means it's on; `no working keyring backend` means install `secret-tool` (the installer offers it) or python3's libsecret bindings. |
| Notification plays a sound but no banner | **macOS:** expected if the app is frontmost (macOS suppresses it) — switch apps. Otherwise set the app's macOS notification style to **Alerts**. |
| App won't open ("unidentified developer") | Apps are ad-hoc signed and built locally (not quarantined); if macOS still blocks, right-click → **Open** once. |
| **Linux:** app doesn't appear in the app menu | The build refreshes the desktop caches, but some sessions only re-scan on login. Log out and back in, or run `update-desktop-database ~/.local/share/applications`. |
| **Linux:** all the apps share one taskbar icon | You're running a build from before the per-service `WM_CLASS` fix — rebuild with `./build-linux.sh`. |
| **Linux:** notifications show a generic icon / wrong app name | The `.desktop` filename must match the app's slug (see **Desktop integration on Linux**). Rebuild rather than renaming files by hand. |
| **Linux:** Calendar reminder never appeared | Calendar only fires reminders with a Calendar view open. If it was open, see [Notification paths on Linux](#notification-paths-on-linux) for the one path that can't be delivered. |
| **Linux:** links open in the wrong browser | The app prefers Chrome/Chromium (native or Flatpak), else your default browser. Set `ELECTRON_APPS_BROWSER=/path/to/browser` to pin it. |
| **Linux (GNOME):** busy cursor for a while after launching an app | Fixed — launchers now set `StartupNotify=false`. GNOME caches launcher files, so after rebuilding, log out and back in once. |
| **Linux:** `gmail: command not found` | `~/.local/bin` isn't on your `PATH` (the build warns about this), or launch from the app menu instead. |
| Need to re-login everywhere | Sessions are per-app and per-account-slot by design (full isolation). |
| Corporate (SSO) sign-in opens in Chrome / can't complete | The IdP isn't recognized, or the hand-off didn't come from a sign-in page. Add your vanity domain or your tenant's host (`acme.okta.com`) via `ELECTRON_APPS_AUTH_DOMAINS` or `auth-domains.json` (see **Enterprise SSO** above), then retry. |
| Clicking a link in a **second** account's window does nothing | Fixed — link routing now runs in every window, not just the first. Relaunch the rebuilt app (⌘Q first). |

---

## Security notes

- The User-Agent / fingerprint spoofing exists solely to let **your own** Google accounts
  sign in to **your own** standalone apps — it doesn't bypass any authentication.
- `contextIsolation` is disabled because the stealth preload must run in the page's main
  world, but the renderer **sandbox stays on** (`sandbox: true`). These wrappers load only
  first-party Google URLs (plus recognized SSO providers during sign-in); other external
  links open in your default browser. Google-host matching is suffix-based, so lookalike
  domains are treated as external.
- Apps are **ad-hoc** code-signed for local use on macOS, not notarized for distribution.
  The Linux build is unsigned and installs only under your home directory — it never needs
  root and touches nothing system-wide.

---

## Google Messages

Messages is one of the built apps — it is in `services.conf` and the installers treat it
exactly like the rest.

This used to be documented as impossible: Messages was said to render only with
`contextIsolation:true`, which the sign-in stealth (which needs `contextIsolation:false`)
rules out, leaving no config that both rendered and signed in. That is no longer true.
Under the standard `STEALTH_WEBPREFS` the page renders fully — 17 stylesheets, correct dark
theme, the whole welcome screen — it offers **both** "Sign In" and "Pair with QR code", so
the QR path that was reported removed is back, and **signing in works**. No `main.js`
change was needed for any of it.

`set-messages-icon.sh` is left in the repo but is no longer part of setting Messages up. It
applied `icons/messages.icns` to a Safari "Add to Dock" web app on macOS, which is the
workaround this app replaces.

## Limitations

- Builds for the **host architecture** automatically (`uname -m`). On macOS export
  `ARCH=universal` for a fat binary; on Linux set `ARCH=arm64`/`x64` to cross-target.
- Web Calendar has no native snooze in notifications (a Google limitation, not this app).
- `mailto:` handling is registered on Linux only; macOS doesn't register the scheme yet.
- On Linux, notifications posted from inside a service worker can't be displayed — see
  [Notification paths on Linux](#notification-paths-on-linux). Calendar reminders are not
  affected.
- Not affiliated with or endorsed by any of the services it wraps.

---

## License

[MIT](./LICENSE) © 2026 Mike Tharpe
