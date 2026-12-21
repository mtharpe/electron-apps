# CLAUDE.md

Guidance for Claude Code working in this repo.

**The common request is "add \<some web app\>".** That is a config change, not a code change
— jump to [Adding an app](#adding-an-app). Everything else here exists so you don't have to
rediscover it.

---

## What this repo is

Each app is one Electron binary wrapping one web URL, packaged per service by a build
script. There is no framework and no runtime dependency: `main.js` + `lib/` + `preload.js`
are the whole program, and `services.conf` is the list of apps.

**Nothing here is Google-specific.** Any URL can be an app; the bundled set just happens to
be Google's. Most web apps need only a `services.conf` line and an icon, and the stealth
layer is inert for them.

The non-obvious code exists for sites that resist being embedded. A browser PWA stays tied
to a browser profile; a plain Nativefier wrapper gets blocked at Google sign-in with *"This
browser or app may not be secure."* Defeating that, while still behaving like a normal
desktop app, is what most of `lib/` and `preload.js` are for.

| File | Role |
|---|---|
| `services.conf` | **The app list.** `name \| icon \| url \| bundle-id \| categories \| related \| drm \| paths \| handlers \| single \| live` — the last six optional. The header comment documents each field. Read by all three installers. |
| `select-services.sh` | Turns user input (names, menu numbers, `--all`) into the set to build. Shared by the macOS and Linux installers. |
| `prereqs.sh` | `ensure_prereqs`: checks node/npm/curl/python3 (required) and rsvg-convert + a keyring client (optional), and offers to install what is missing via the system package manager — asks first; `INSTALL_PREREQS=1`/`0` to decide in scripts. Image-based hosts get the command instead. Shared by the macOS and Linux installers. |
| `build-linux.sh` | Linux: package, install under `$PREFIX`, write `.desktop` + icon ladder, resolve the icon theme. |
| `build.sh` | macOS: package, install to `~/Applications` (or `$INSTALL_DIR`), register URL handlers in `Info.plist`, ad-hoc codesign. Dispatches to `build-linux.sh` on Linux. |
| `build-win.ps1` | Windows: package, generate `.ico` from `icons/png/`, install under `%LOCALAPPDATA%\Programs\electron-apps`, create Start Menu shortcuts with `AppUserModelId`, register URL handlers under `HKCU`. |
| `main.js` | Entry point only: creates the windows, wires the modules together, owns the app lifecycle. ~572 lines. |
| `lib/config.js` | This app's identity, read from `app-config.json`. `ROOT` is here — modules under `lib/` must resolve bundled files against it, not `__dirname`. |
| `lib/util.js` | `wait`, `logRecovery`, `hasSuffix`, `pathUnder`. Depends on nothing. |
| `lib/window-registry.js` | Owns the slot→window map and the Accounts window. Depends on nothing — that is the point; it is what keeps theme/accounts/recovery from requiring each other. |
| `lib/chromium.js` | Stealth UA + client hints, `STEALTH_WEBPREFS`, per-session header spoof, the Widevine wait. |
| `lib/theme.js` | Light/dark: the appearance portal, the GTK frame, the pinned preference. |
| `lib/accounts.js` | Account slots: `accounts.json`, Chrome's profile list, labels, slot identity. The data layer — knows nothing about menus or windows. |
| `lib/routing.js` | Whether a URL loads in-app or goes to the real browser, and how it gets there. Out-of-scope pages on a path-scoped app's own domain open in an in-app viewer window. |
| `lib/handoff.js` | A link headed for the browser that another installed app claims opens in that app instead. Each app registers its claim in `<appData>/electron-apps/apps/<slug>.json` at startup. |
| `lib/handlers.js` | Link schemes the app takes over, from `services.conf`'s `handlers` field (`mailto:` for Gmail). Resolves a scheme to an in-app URL; `openHandled`/`openWindow` open it, through an opener `main.js` registers so `routing.js` can use it without requiring `main.js`. |
| `lib/notifications.js` | Native notifications, the web-notification mirror, and app-icon badging. |
| `lib/badge.js` | Pure per-window unread notification badge counter (tag-deduped, focus/close cleared). Depends on nothing. |
| `lib/recovery.js` | Retry after a failed navigation; reload after the machine wakes. |
| `lib/window-restore.js` | Which account windows open at launch: "Open at launch" slots plus, while Reopen is on, the last session's. Per app, in `<userData>/restore.json` — not the shared `accounts.json`. Also persists each slot's zoom (and bounds, as a fallback when `window-place` has no record). |
| `lib/window-place.js` | Monitor-aware window placement (X11 only): remembers the display and bounds per slot in `<userData>/window-place.json`; on Wayland the desktop positions windows and this only records. |
| `lib/page-tweaks.js` | Per-webContents page adjustments: custom CSS, window title, context menu. |
| `lib/menu.js` | The application menu. |
| `preload.js` | Runs in the page's main world: the stealth layer + notification mirror. |
| `accounts.html` / `accounts-preload.js` | The Configure Accounts window (ordinary hardened renderer, not the stealth one). |
| `session-sync.js` | Single sign-on: shares an established Google session between the apps, encrypted, keyed by email. Fail-closed if no keyring. |
| `icons/*.icns`, `icons/png/` | App artwork. The Linux build extracts PNG from `.icns` automatically. |
| `docs/` | README images, generated from `icons/png/`. |
| `styles/<slug>.css` | Optional per-app CSS, injected on that app's own host. `styles/gmail.css` is the shipped example. |
| `scripts/<slug>.js` | Optional per-app page script, same host-only terms as the CSS, for what a stylesheet can't do. `scripts/gmail.js` makes Delete press Gmail's Delete button outside text fields (works with keyboard shortcuts off); `scripts/messenger.js` posts message notifications by watching the chat list, because Facebook only notifies via web push and Electron has no push service: one banner per chat per minute, held 3s so a message read elsewhere never notifies, and taken down once the chat is read. |
| `icons/png/<icon>.png` | App artwork. Tidal's came from its own web app manifest, which is where to look for any site's icon. |
| `icons/theme/<Theme>/` | Icons hand-authored to match a specific icon theme, for apps that theme has nothing for. Not installed by the build — copied in by hand, and re-copied after a theme update. |

---

## The one rule: the slug

`slugify(name)` (in `select-services.sh`) turns `"Google Calendar"` into `google-calendar`,
and that one string is **simultaneously**:

- the executable name,
- the `~/.local/bin` symlink,
- the `.desktop` **filename**,
- the icon name (`Icon=google-calendar`),
- `package.json`'s `productName`, which becomes the window's `WM_CLASS`.

Break the agreement and things fail in ways that don't look related:

- `WM_CLASS` comes from `productName` baked in at package time. **Not** from the executable
  name, `app.setName()`, or `--class` — those are applied too late. Get it wrong and every
  app collapses into one taskbar icon that no `.desktop` file matches.
- Notification identity comes from the `desktop-entry` hint Electron derives from the same
  name. Rename the `.desktop` file without renaming the slug and notifications silently
  lose their icon and their entry in the desktop's notification settings.

Never rename one of these by hand. Change the name in `services.conf` and rebuild.

---

## Adding an app

### 1. Choose the URL carefully — this is where the real trap is

**Prefer the standalone page a human would use.** Plenty of web apps ship an *embedded*
variant meant to live in an iframe inside another product. Loaded standalone it renders as
a stripped-down panel and cannot theme itself, because it expects a parent frame to drive it.

This repo shipped that exact bug: Tasks was configured as
`tasks.google.com/embed/?origin=https://calendar.google.com`, which is the panel Calendar
hosts in an iframe. It rendered with no sidebar, no Lists, no account UI, and in light mode
on a dark desktop. It also redirects itself to `/tasks/`, so a manual reload "fixed" it —
which made it look like a load bug for a long time. The fix was one line:
`https://tasks.google.com/tasks/`.

Before committing a URL, load it and confirm it looks like the real app, not a widget.

### 2. Add the entry and an icon

```bash
# services.conf — Google or not, same shape
"Linear|linear|https://linear.app/|com.example.linearapp|Development;ProjectManagement;"
```

Drop `icons/linear.icns` in place. It serves both platforms: the Linux build extracts the
largest embedded PNG itself. A bare `icons/png/linear.png` is enough **for Linux only** —
`build.sh` passes `icons/<icon>.icns` straight to the packager and has no PNG fallback.

The fifth field is a [freedesktop category
list](https://specifications.freedesktop.org/menu-spec/latest/apa.html); macOS ignores it.
Five optional fields follow, all empty for a typical app — see `services.conf`'s header:

- `related` — other registrable domains the product spans, kept in-app (Messenger:
  `messenger.com`).
- `drm` — `1` if it plays Widevine content (Tidal). Without it the app skips the CDM wait
  and download.
- `paths` — a URL-path allowlist on the app's own domain, for an app that is only a tenant
  of a bigger site (Messenger: `/messages`, the call and media pages, the auth flow).
  Everything else on that domain opens in an in-app **viewer window** (same session, free to
  roam the domain), so a reel or shared post sent in a chat opens signed in while the main
  window never leaves its paths. A prefix the *main window* needs (sign-in steps, calls)
  shows up in the log as `opened viewer window for https://<host>/<first-segment>/…` —
  that line names what to add. Calls were broken this way until `/groupcall` and
  `/videocall` were added, and 2FA until `/two_factor`.
- `handlers` — link schemes the app takes over, as `scheme=https-template` with `%s` for the
  encoded link (Gmail: `mailto=https://mail.google.com/mail/?extsrc=mailto&url=%s`). Linux
  declares it in the `.desktop` file; the user still picks the default
  (`gio mime x-scheme-handler/mailto gmail.desktop`).
- `single` — `1` for a one-account app (Google Messages, Messenger): Account 1 only, no
  New Account Window, nothing else opens at launch. The shared `accounts.json` keeps its
  six slots regardless (`ACCOUNT_SLOTS`); this bounds the app's windows (`WINDOW_SLOTS`).

### 3. Build just that app

```bash
./build-linux.sh linear          # short key, slug, or full name — any case
./build-linux.sh --list          # if unsure what a service is called
```

A subset build leaves other installed apps untouched, so this is safe to iterate on.

### 4. Verify it actually works — do not skip this

A new app can fail in ways the build cannot detect: the site may block sign-in, the page may
render blank under the stealth preferences, or the URL may be an embedded variant. See
[Verifying an app](#verifying-an-app) for the recipe.

---

## Verifying an app

**A complete DOM is not proof the right page loaded.** `readyState: "complete"` with
stylesheets and text present is entirely consistent with having loaded the wrong page. When
a symptom is visual, capture pixels — do not reason from the DOM and do not argue with what
the user reports seeing.

Launch with a debugging port and drive it over CDP:

```bash
/home/$USER/.local/lib/<slug>/<slug> --remote-debugging-port=9222 &
curl -s http://127.0.0.1:9222/json/list | python3 -m json.tool   # confirm the target + URL
```

Node 22+ has a built-in `WebSocket`, so a CDP client needs no dependencies. Write it as an
ES module (`import`, not `require`, or Node rejects the file for mixing `require` with
top-level `await`):

```js
// cdp.mjs — evaluate an expression in the app's page
import fs from 'node:fs';
const list = await (await fetch('http://127.0.0.1:9222/json/list')).json();
const page = list.find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
const send = (method, params) => new Promise((resolve) => {
  const id = 1;
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id === id) resolve(m.result);
  });
  ws.send(JSON.stringify({ id, method, params }));
});
// Screenshot: the only honest check for "does this look right"
const shot = await send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync('shot.png', Buffer.from(shot.data, 'base64'));
ws.close();
```

Then **look at the image**. Check the app's real chrome is present (sidebar, account avatar,
navigation) — not just that some text rendered.

Useful things to evaluate via `Runtime.evaluate`:

```js
location.href                                          // did it redirect somewhere else?
document.readyState
getComputedStyle(document.body).backgroundColor        // light/dark actually applied
matchMedia('(prefers-color-scheme: dark)').matches     // what the page was told
document.styleSheets.length
```

Sign-in cannot be verified without real credentials. Say so rather than implying it works.

**Always close the debug-port instance and relaunch normally when done** — it leaves an open
localhost debugging socket otherwise.

---

## Architecture notes

Things that look like they could be simplified, but cannot.

### The module graph is acyclic on purpose

`main.js` was one 1,700-line file. It is now an entry point over `lib/`, and the split has
exactly two places where the obvious wiring would close a require cycle. Both are broken the
same way — **injection from `main.js`, never a back-import**:

- `theme.js` and `accounts.js` each need the application menu rebuilt when they change, but
  `menu.js` reads *from* both. So they take a callback: `theme.onChanged(buildMenu)` and
  `accounts.onChanged(buildMenu)`, registered once in `main.js`. Inside those modules the
  call site is `changedCb()`, not `buildMenu()`.
- `menu.js` needs to open account windows, which are created in `main.js`. So it takes them
  through `menu.init({ openAccountWindow, nextFreeSlot, openAccountsWindow })`.

`lib/window-registry.js` exists for the same reason: theme, accounts and recovery all need
"the window for slot N", and routing that question through each other is what would make the
graph cyclic. It therefore **depends on nothing**; keep it that way. Note its accessor pair
for the Accounts window — `accountsWindow` is a `let`, and `require()` copies a value rather
than binding a slot, so a bare export would freeze at `null`.

Two traps when moving code into `lib/`:

- **`__dirname` now points at `lib/`.** Anything resolving a bundled file (`preload.js`,
  `styles/`, `app-icon.png`, `app-config.json`) must use `ROOT` from `lib/config.js`.
- **Module scope now runs at require time, which is before `app.setName()`.** In the single
  file, `const EXTRA_AUTH_SUFFIXES = loadExtraAuthSuffixes()` sat *below* `setName`, so
  `app.getPath('userData')` was already correct. As a module it would run first and read
  `auth-domains.json` out of the wrong directory — and finding nothing there is
  indistinguishable from the normal empty case, so it would never look broken. It is lazy
  now. Anything else touching `userData` at module scope needs the same treatment.

### The stealth layer

`lib/chromium.js` forces a Chrome User-Agent plus matching `Sec-CH-UA` client-hint headers on
every request; `preload.js` patches the page-side fingerprint (`navigator.userAgentData`,
`navigator.webdriver`, `window.chrome`, and scrubs Electron/Node globals). **Both halves are
required** — UA spoofing alone is what Nativefier does, and it is not enough.

The spoof always claims the **host** platform. Claiming macOS while running on Linux
contradicts the rest of the fingerprint, and self-inconsistency is exactly what the check
looks for. The Chrome major is derived from `process.versions.chrome` so it can never lag
the bundled engine.

### `contextIsolation: false` **and** `sandbox: true`

Both, together, deliberately. The preload must share the page's main world to patch
`navigator`, hence no context isolation. But with the sandbox *also* off, Calendar's
live-data channel (`signaler-pa.clients6.google.com`) intermittently fails for **secondary**
multi-login accounts — the "Could not load the data" error. A sandboxed preload still
patches the main world and still reaches `ipcRenderer`, so nothing is lost.

### Notifications

Google's web notifications do not all reach the Linux desktop, and mirroring one the
platform *already* delivers shows the user two identical banners. Measured on Electron 42:

| Posted by | Electron delivers it? | What we do |
|---|---|---|
| `new Notification(...)` from the page | yes | leave alone (mirroring double-banners it) |
| `registration.showNotification(...)` from the page | never | mirror it |
| `showNotification(...)` inside a service worker | never | **cannot be fixed** — worker preloads run in a separate realm |

**Web push never arrives** — Electron has no push service (`pushManager.subscribe()` →
`AbortError: Registration failed - push service not available`, measured). A site that only
notifies by push needs a page script that watches its UI instead; Messenger is that case
(`scripts/messenger.js`: a bold chat-list row whose preview changed, while unfocused).

Clicking any of them raises the window that posted it (`focusFromNotification`), which logs
`notification click (<source>) → slot N focused` or `NOT focused`. On GNOME Wayland only a
real click is honoured: Electron hands libnotify's activation token to the next raise, and a
synthetic click (CDP `dispatchEvent`) has none, so it logs `NOT focused after 3s` — that is expected,
not a bug. Verify with a real click on a banner. Main-process `Notification` objects must be
held until clicked or closed (`live`); a collected one leaves its banner up but drops the click.

### Context menu & spell check

**`webPreferences.spellcheck: true` gets you squiggles and nothing else.** Electron ships no
default context menu, so until `attachContextMenu()` existed, right-clicking a red-underlined
word did nothing — no suggestions, no way to apply one, no way to teach it a word. The
underline was the whole feature, which reads to a user as "this app has no spell check".
That is the report this started from; the engine was never the problem.

What was measured on the two apps the report came from, before assuming anything was broken:

| | Google Messages | Messenger |
|---|---|---|
| composer element | bare `<textarea>`, no `spellcheck` attr → Blink defaults it **on** | `spellcheck="true"` explicitly |
| `en-US-*.bdic` in the app profile | present | present |
| red underlines actually render | yes (screenshot) | yes (screenshot) |
| right-click offered anything | **no** | **no** |

So diagnose in that order: the dictionary in `<userData>/Dictionaries/` proves the
spellchecker initialised, and the composer's resolved `el.spellcheck` proves the *page*
allows checking. Neither proves the user can act on a misspelling.

The handler is attached in `web-contents-created`, so it is app-independent — **one fix
covers every app**, and a new app in `services.conf` gets it for free. Nothing here is
per-service. Coverage as it stands, kept separate by *how* each was established:

| App | Confirmed by | Notes |
|---|---|---|
| Google Messages | CDP: right-click returned `misspelledWord` + suggestions | `["dispelled"]` for `mispelledwrd` |
| Messenger | CDP: same, identical template | composer is Lexical, `contenteditable` |
| Gmail | by hand | |
| Google Keep | by hand; note body's `el.spellcheck` also measured `true` | |
| Google Tasks | by hand | its task input was not reachable from the top document by script |
| Google Calendar | by hand; the people-search input measured `true` | |

Tidal is the one app with nothing worth spell checking, and is untested.

Two things that are easy to get wrong here:

- **Build the menu per event, not once at startup.** `params.dictionarySuggestions` is only
  populated when the cursor is over a misspelling; a menu built ahead of time has nothing to
  put in it.
- **Join sections with separators instead of emitting separators inline.** A right-click on
  correctly-spelled text, or on nothing, empties a section — inline separators then strand a
  divider at the top or bottom of the menu.

`Add to Dictionary` is per-`session`, so a word lands in that app's own profile. Each app has
its own userData dir, so a word taught to Messenger is not known to Gmail. That is a
consequence of the one-app-one-profile design, not a bug to fix.

**Verifying it:** dispatch a real right-click over a misspelling via CDP
(`Input.dispatchMouseEvent` with `button: 'right'`) and check what Chromium hands the
handler — `misspelledWord` and `dictionarySuggestions`. In a contenteditable, get the word's
position from a `Range` over its text node; the text does not start at the box's left edge,
and clicking a fixed offset lands in the padding and reports `misspelledWord: ""`.

The menu's *rendered* appearance cannot be verified the usual way: `Page.captureScreenshot`
only captures web contents, and a native GTK menu is not in it. GNOME also refuses desktop
capture under Wayland (`org.gnome.Shell.Screenshot` → `AccessDenied`), so there is currently
no way to photograph one on this machine. Verify the params and the built template, and say
that is what was verified.

**These apps are signed into real accounts. Prefer a read-only probe.** Reading
`el.spellcheck` answers "will spell checking work on this page" without touching anything;
synthetic typing answers the same question and can cost the user real data. Driving keystrokes
into Keep to test this wrote a junk note into the account, and a `Ctrl+A` whose focus had
silently landed on the note grid rather than a text field selected all 708 notes — Keep binds
select-all to the grid, and one keystroke further would have been destructive. If you must
type: assert the focused element is the one you think it is *immediately before* each
keystroke batch, never count backspaces to undo (a right-click selects the misspelled word, so
the first backspace eats the selection and the rest run off the end), and re-read the app's
own state afterwards rather than trusting the edit. Test against a scratch
`--user-data-dir` when the check does not require the user's real content.

### Load recovery

Nothing in Electron retries a failed navigation. `lib/recovery.js` adds a backoff retry on
`did-fail-load`. Two non-obvious details, both found by measurement:

- **A failed navigation still commits Chromium's error document, which fires
  `did-finish-load`.** Resetting retry state there cancels the retry microseconds after
  queueing it — the symptom is that nothing ever retries. Hence the `loadFailed` WeakSet,
  reset on `did-start-loading`.
- Retries call `loadURL(url)` rather than `reload()`, so recovery doesn't depend on what
  Chromium left in the history entry.

`ERR_ABORTED` (-3) is an ordinary superseded navigation, not a failure — retrying on it
fights the page.

### Single sign-on (session-sync.js)

Shares an *established* Google web session between the apps so each account is signed in
once, not once per app. It does not create sessions or bypass 2FA — it copies auth cookies
between the user's own apps.

Design points that are load-bearing, not incidental:

- **Keyed by `sha256(email)`, never by slot.** Slot N in two apps is *supposed* to be the
  same account, but if it isn't, keying by slot would let one app log another out of the
  right account. Keying by identity means an app only ever adopts a session for the email
  that slot is meant to be.
- **Encrypted with a key in the OS keyring**, not Electron `safeStorage` — safeStorage's key
  is scoped per app name, so one app cannot decrypt another's blob (measured). The keyring is
  chosen by capability, not platform: `getKey()` tries libsecret (`secret-tool`), libsecret
  through python3's `gi` bindings, KDE Wallet (`kwallet-query`), and macOS Keychain
  (`security`) in order, and enables the feature only
  for a backend that survives a real store→lookup→compare round-trip. A backend whose binary
  is absent, whose store is locked, or that silently drops the write fails that check and is
  passed over; if none passes, the feature is off. This is the answer to "we can't know the
  capabilities on someone else's machine" — it finds out by using it, never by assuming.
  The python path exists because an image-based host can have the keyring and the library
  but not the CLI: Vanilla OS had gnome-keyring running and `gi` Secret loadable, no
  `secret-tool` — so SSO had silently been off there all along. Both libsecret paths use
  the same attributes and read each other's item.
  Libsecret (plus the python path on Vanilla OS) and macOS Keychain (via `security -i` stdin so
  the key never appears in `ps`) are verified on real hardware; kwallet and Windows DPAPI
  (`ProtectedData`, `CurrentUser` scope) are written to spec and made safe by the round-trip,
  which never reports success it didn't observe. Non-Google apps call `initLazy()` so apps that
  never touch Google auth (Messenger, Apple Music) never spawn a keyring process or watch
  `sessions/`, while apps with "Continue with Google" (Tidal) initialize on demand.
- **Key creation is serialised by a lock file** (`<storeDir>/.key-create.lock`, `O_EXCL`).
  Store-then-read-back alone does not converge: apps starting a few hundred ms apart each
  store their own key and read it back before the next one's store lands, so each keeps a
  different key while the keyring keeps only the last. Measured: six apps started together
  all logged `ready`, and the published file then failed to decrypt with the keyring's key.
  A test with staggered starts gave 3-4 distinct keys among six workers without the lock,
  one with it. Check with a real decrypt of the `.enc` files, not with the `ready` log line.
- **Publish on `did-finish-load`, not only on cookie-`changed`.** Cookies restored from disk
  on a normal launch arrive with no `changed` event, so a signed-in app that just starts up
  would never share its session. The cookie listener still covers interactive login and
  rotation.
- **Publish every known slot at startup, window or not** (`publishKnownSlots`). The apps
  reopen only Account 1 at launch, so publishing only from a loaded window meant an account
  signed in elsewhere (Account 3 in Tasks) was never shared again after a restart.
- **"Signed in" means an `SID`-family cookie, nothing less** (`SIGNED_IN_NAMES`).
  accounts.google.com sets `__Host-GAPS` on a visitor who has NOT signed in. Counting it
  made a signed-out window look signed in — so it never adopted, and then published its lone
  GAPS cookie over the real session (measured: a 25-cookie session replaced by a 1-cookie
  one 7s later). `sessionHash` returns null without one, which gates publish, `hasSession`
  and adoption at once; `readStored` ignores a stored file without one.
- **Watch the redirect, not only the start.** A signed-out Gmail starts at mail.google.com
  and the server redirects it to sign-in within the same navigation (one history entry).
  That fires `did-redirect-navigation`, never `did-start-navigation`, so adoption never ran.
  `adopting` stops the two events from injecting twice.
- **Gather cookies with `get({})` then filter, never `get({domain})`.** The domain query
  misses host-only auth cookies on subdomains (accounts./mail.google.com) — measured 17 vs 43,
  and a 17-cookie graft does NOT sign you in. This one shipped as a bug in the first draft and
  was only caught by loading Gmail and checking the result, not by counting cookies.

Test the round-trip without touching a real profile: launch the installed app with a scratch
`--user-data-dir` (signed out) and a debug port. The account labels are shared, so its slots
already know their emails and adopt from the real store at sign-in — look for `adopted
session for …` in its output, then check the windows over CDP: titles of the form
`Inbox - <email>`. A cookie count is not enough — verify the page is actually authenticated.
Delete the scratch profile afterwards; it now holds copies of real sessions.

Two more things that read wrong: the on-disk `Cookies` database lags the live jar by up to
~30s (Chromium batches writes), so poll it rather than concluding from one read; and its
cookie *names* are plaintext — read them from a copy of the file, never the values.

### DRM (why Electron is a fork here)

`package.json` pins Electron to [castlabs ECS](https://github.com/castlabs/electron-releases)
(`v42.8.0+wvcus`), not stock Electron. Stock ships no Widevine CDM, so a DRM service cannot
play in it — measured, `requestMediaKeySystemAccess('com.widevine.alpha')` throws
`NotSupportedError`. It is a drop-in fork at the same Electron version, so the non-DRM apps
run on an identical Chromium.

Three ways this bites if you are not expecting it:

- **Never run `npm install electron`.** Naming the package explicitly resolves stock Electron
  from the registry and silently replaces the fork; apps still build and simply never play
  DRM. The build scripts run a bare `npm install` deliberately.
- **The build fetches the fork's zip itself; packager never downloads Electron.** Left to
  itself, `@electron/packager` fetches through `@electron/get` from `electron/electron`,
  where the `+wvcus` tag does not exist, and no combination of `ELECTRON_CUSTOM_*` /
  `ELECTRON_MIRROR` settings matches castlabs' asset names (the reasoning is in both build
  scripts). So each script `curl`s `electron-v<ver>+wvcus-<platform>-<arch>.zip` from
  castlabs' releases into `ELECTRON_ZIP_DIR` (default `~/Library/Caches/electron-apps` or
  `~/.cache/electron-apps`) and passes `--electron-zip-dir`. The staged name must keep the
  `+wvcus` suffix or packager reports the zip missing. Overrides, none required:
  `ELECTRON_ZIP_URL` (the full URL), `ELECTRON_MIRROR` (just the base URL),
  `ELECTRON_ZIP_DIR` (the cache).
- **Windows in a DRM app must wait for `components.whenReady()`.** A renderer created before
  the CDM is installed never gets one and fails to play for its whole life.
  `whenWidevineReady()` does this, bounded at 15s so a machine with no network still opens
  its windows. **Non-DRM apps skip the wait**: it is gated on `cfg.drm`, which is set from
  the `drm` column in `services.conf`. Without the flag the wait is 0 ms AND the ~21 MB
  Widevine CDM is never downloaded per app — pure loss for apps that never touch DRM.

Verify with `createMediaKeys()`, not just `requestMediaKeySystemAccess` — the former proves a
usable CDM rather than a feature-detect:

```js
const a = await navigator.requestMediaKeySystemAccess('com.widevine.alpha', [{
  initDataTypes: ['cenc'],
  audioCapabilities: [{ contentType: 'audio/mp4; codecs="mp4a.40.2"' }]
}]);
await a.createMediaKeys();
```

### Per-app CSS

`styles/<slug>.css` (shipped) and `<userData>/custom.css` (the user's) are concatenated and
injected on every document load, but **only on the app's own host** — a Gmail rule has no
business running on the sign-in page or an SSO provider's.

This was Gmail-specific code in the main process until it became a file convention. If a new app
needs a tweak, add a stylesheet; do not add a hostname branch.

`app-config.json` carries the `slug` for this, written by both build scripts.

**Verifying injection:** `document.styleSheets` does **not** enumerate what
`webContents.insertCSS` adds — checking there reports a false negative. Test with a custom
property instead:

```css
:root { --probe: yes; }        /* temporarily, in the stylesheet */
```
```js
getComputedStyle(document.documentElement).getPropertyValue('--probe')
```

### Icon theming (Linux)

The `.desktop` icon is themed for free: `Icon=<slug>` is a *name*, resolved through the
user's active theme. The runtime icon (`resources/app-icon.png`, used for notification
banners and the window) is a *path*, so the installer resolves it at build time against the
machine's theme and rasterises SVG to 256px.

**Read each theme's `index.theme` `Directories`, never walk the tree.** Themes symlink
subdirectories into sibling themes (`Colloid-Dark/apps/scalable ->
../../Colloid-Light/apps/scalable`), and `os.walk` does not follow symlinks — a walk
silently misses those icons and falls through to hicolor, the opposite of what the desktop
shows. Bundled icons stay installed in `hicolor` even when a theme wins; it is the end of
every inheritance chain and the only thing preventing a blank icon after a theme switch.

Cross-check any change here against GTK's own resolver:

```bash
python3 -c "
import gi; gi.require_version('Gtk','3.0')
from gi.repository import Gtk
print(Gtk.IconTheme.get_default().lookup_icon('google-keep', 256, 0).get_filename())"
```

---

## Build & install

```bash
./build-linux.sh                   # interactive menu; all apps if not a terminal
./build-linux.sh gmail keep        # subset — leaves other installed apps alone
./build-linux.sh --all --list      # everything / show the catalogue
./build-linux.sh --uninstall [names...]
PREFIX=/some/where ./build-linux.sh
ICON_THEME=Papirus-Dark ./build-linux.sh
```

Installs entirely under `$PREFIX` (default `~/.local`) — no root, nothing system-wide.
`--uninstall` deliberately leaves signed-in sessions in `~/.config/<App Name>/` alone.

The Linux build rewrites `package.json`'s `productName` per service and restores it on exit,
trapping `INT TERM HUP PIPE` as well as `EXIT` — piping the build into something that exits
early would otherwise strand a half-built `productName` in the working tree. `build.sh` does
not: macOS takes the name from packager's appname argument and `app.setName()`, so
`productName` is neither read nor rewritten there.

Scripts must stay **bash 3.2 compatible** (macOS still ships it): no associative arrays, no
`mapfile`, no bare expansion of a possibly-empty array under `set -u` — use
`${arr[@]+"${arr[@]}"}`.

---

## Memory

Each app is its own Electron process tree — roughly **200–300 MB resident** with one window
(most of it Chromium's main/GPU/utility/zygote processes; the page's JS heap is usually only
tens of MB). An extra account window adds a renderer, about **70–125 MB**. The app itself
keeps only bounded state (notification `live`/`shown` caps, viewer maps, per-slot hashes), so
memory growth over a long session is page-side, not ours.

Two opt-ins, both **off by default**:

- `ELECTRON_APPS_MEMORY_LOG=1` — log resident-memory totals (and a per-process-type
  breakdown) to the journal 5 s after startup and every 10 minutes.
- `ELECTRON_APPS_IDLE_RELOAD_MIN=N` — when an account window has been minimized/hidden and
  unfocused for N minutes, load the app's home page again. It skips audible windows and
  anything not on the app's own URL, returns to a known-good URL, and lets the load-recovery
  layer retry a failure — so the window comes straight back rather than staying down. A
  notification that arrives during the reload can still be missed (Messenger's chat-list
  watcher re-baselines), so use a long interval on notification-critical apps.
- To bake both into menu launches, build with
  `ELECTRON_APPS_EXEC_ENV="ELECTRON_APPS_MEMORY_LOG=1 ELECTRON_APPS_IDLE_RELOAD_MIN=60" ./build-linux.sh`;
  it becomes an `env …` prefix in the `.desktop` `Exec=` line (a rebuild otherwise rewrites
  that file without it).

Measured on this host: Messenger and Google Messages each ~220 MB RSS; the container debug
build ~290 MB PSS. `--enable-low-end-device-mode` saved ~8 MB; `--js-flags=--max-old-space-size`
changed nothing; `--enable-features=NetworkServiceInProcess` was ~140 MB *worse*. Fewer
windows/apps and occasional idle reloads are the real levers.

---


| Symptom | First thing to check |
|---|---|
| Page looks wrong / half-rendered | Screenshot it over CDP. Then compare `location.href` against `services.conf` — an embedded variant is the usual cause. |
| Blank or stale after wake-from-sleep | `journalctl --user --since today \| grep -i <slug>` for `ERR_INTERNET_DISCONNECTED`. |
| App doesn't appear in the menu | `update-desktop-database ~/.local/share/applications`; some sessions only rescan at login. |
| All apps share one taskbar icon | `WM_CLASS` / `productName` mismatch — rebuild, don't rename files. |
| Notification has a generic icon | `.desktop` filename must equal the slug. |
| Busy/spinner cursor after launch (GNOME) | `StartupNotify` must be `false` — Electron never consumes the launch's `XDG_ACTIVATION_TOKEN`. GNOME Shell keeps its cached copy of a `.desktop` file when only `StartupNotify` changes, so an edit to an existing install is not seen until logout/login (or an `Exec` change). |
| Sign-in says "browser may not be secure" | Bump `electron` in `package.json` and rebuild; the spoofed version follows automatically. |
| "No spell check" | Check whether misspellings are *underlined* first. Underlined means the engine is fine and the complaint is really about the context menu; not underlined means the page suppressed it (`el.spellcheck === false`) or no dictionary reached `<userData>/Dictionaries/`. |

Apps enforce a single instance **per user-data dir**, so a second launch just focuses the
running window. To run an isolated instance for testing, pass
`--user-data-dir=/tmp/scratch` — that also gives you a signed-out profile.

---

## Conventions

- **Commits must be signed.** `main` is protected: signed commits required, enforced for
  admins, no force-push, no deletion. Direct pushes to `main` are allowed if signed.
- Branch for changes and open a PR; recent history is all merged PRs.
- Conventional-commit subjects (`fix:`, `feat:`, `docs:`, `fix(tasks):`).
- Commit bodies here carry *why*, and record what was measured rather than assumed. Match
  that — a body explaining a non-obvious finding is worth more than a tidy subject.
- Comments in this codebase explain reasoning, not mechanics. Keep that density; do not add
  narration of what the next line does.
- **Do not claim something works that you did not verify.** Say plainly what was tested,
  what was not, and why.
