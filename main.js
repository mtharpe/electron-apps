// Entry point. Everything substantive lives in lib/ -- this file creates the windows, wires
// the modules to each other, and owns the app lifecycle.
//
// The module graph is deliberately acyclic. Two places would otherwise close a loop, and
// both are broken the same way, by injection from here rather than by a back-import:
//
//   theme.js and accounts.js both need the application menu rebuilt when they change, but
//   menu.js reads from both -> they take a callback (onChanged), registered below.
//
//   menu.js needs to open account windows, which are created here -> it takes those actions
//   through menu.init(), registered below.
const { app, BrowserWindow, session, ipcMain, powerMonitor, Notification } = require('electron');
const path = require('path');
const fs = require('fs');

const sessionSync = require('./session-sync');
const windowPlace = require('./lib/window-place');
const {
  cfg, APP_NAME, APP_URL, APP_HOST, APP_ICON, APP_SLUG, APP_BUNDLE_ID,
  IS_MAC, IS_WIN, IS_LINUX, IS_GOOGLE_APP, ACCOUNTS_DIR,
} = require('./lib/config');
const { logRecovery, isAppUrl, parseHostList } = require('./lib/util');
const { createIdleReloader } = require('./lib/idle-reload');
const { windows, focusWindow, getAccountsWindow, setAccountsWindow } = require('./lib/window-registry');
const { CHROME_UA, STEALTH_WEBPREFS, spoofSession, whenWidevineReady } = require('./lib/chromium');
const {
  loadThemePreference, applyColorScheme, applyGtkTheme, watchPortalColorScheme,
  windowBackground,
} = require('./lib/theme');
const theme = require('./lib/theme');
const {
  WINDOW_SLOTS, PROFILE_AUTO, PROFILE_NONE, loadAccounts, watchAccountsFile, accountConfig,
  persistSlots, accounts, chromeProfiles, profileForSlot, accountLabel, rememberAccountEmail,
  refreshAccountPresentation, getDirtySlots,
} = require('./lib/accounts');
const accountsModule = require('./lib/accounts');
const { attachExternalLinkRouting, isFirstPartyHost, isFirstPartyUrl, isAuthHost, inAppUrl } = require('./lib/routing');
const handlers = require('./lib/handlers');
const handoff = require('./lib/handoff');
const { showNotificationFor } = require('./lib/notifications');
const { attachLoadRecovery, recoverAfterResume } = require('./lib/recovery');
const {
  loadRestoreState, takeLaunchSlots, noteWindowOpened, noteWindowClosed,
  getReopenAccounts, setReopenAccounts, getLaunchSlots, setLaunchSlots,
  getWindowGeometry, noteWindowGeometry,
} = require('./lib/window-restore');
const {
  loadCustomCss, applyCustomStyles, manageWindowTitle, attachContextMenu,
} = require('./lib/page-tweaks');
const menu = require('./lib/menu');
const { buildMenu } = menu;

// How long a new window waits for a first frame before it is shown anyway.
const REVEAL_DEADLINE_MS = 4000;

// Memory controls, both opt-in (default off).
//   ELECTRON_APPS_MEMORY_LOG=1        log resident memory totals to the journal
//   ELECTRON_APPS_IDLE_RELOAD_MIN=N   reload a hidden account window idle for N minutes
const IDLE_RELOAD_MIN = (() => {
  const n = Number(process.env.ELECTRON_APPS_IDLE_RELOAD_MIN);
  return Number.isFinite(n) && n > 0 ? n : 0;
})();
const IDLE_RELOAD_MS = IDLE_RELOAD_MIN * 60000;
const IDLE_CHECK_MS = IDLE_RELOAD_MS
  ? Math.max(1000, Math.min(60000, IDLE_RELOAD_MS / 2))
  : 60000;
const MEMORY_LOG = process.env.ELECTRON_APPS_MEMORY_LOG === '1';

const PATH_SCOPED = parseHostList(cfg.paths).length > 0;
const idleReloader = createIdleReloader({
  windows,
  appUrl: APP_URL,
  pathScoped: PATH_SCOPED,
  idleMs: IDLE_RELOAD_MS,
  log: logRecovery,
});

function logMemoryUsage() {
  try {
    const procs = app.getAppMetrics();
    let total = 0;
    const by = {};
    for (const p of procs) {
      const mem = p.memory || {};
      // Electron 42 reports workingSetSize (KB); older/newer shapes use residentSet or
      // private+shared. Accept whichever this build provides.
      const kb = typeof mem.workingSetSize === 'number' ? mem.workingSetSize
        : typeof mem.residentSet === 'number' ? mem.residentSet
          : (mem.private || 0) + (mem.shared || 0);
      total += kb;
      const kind = p.type || 'other';
      by[kind] = (by[kind] || 0) + kb;
    }
    const parts = Object.keys(by).sort().map((k) => k + ' ' + Math.round(by[k] / 1024) + 'MB');
    logRecovery('memory: ' + Math.round(total / 1024) + ' MB total (' + parts.join(', ') + ')');
  } catch (e) { /* metrics unavailable; never fatal */ }
}

function startMemoryReporting() {
  if (!MEMORY_LOG) return;
  const first = setTimeout(logMemoryUsage, 5000);
  if (first.unref) first.unref();
  const timer = setInterval(logMemoryUsage, 10 * 60 * 1000);
  if (timer.unref) timer.unref();
}

function startIdleReloadWatcher() {
  if (!IDLE_RELOAD_MS) return;
  const timer = setInterval(() => idleReloader.maybeReload(), IDLE_CHECK_MS);
  if (timer.unref) timer.unref();
}

app.on('web-contents-created', (e, wc) => {
  applyCustomStyles(wc);
  manageWindowTitle(wc);
  attachExternalLinkRouting(wc);
  attachLoadRecovery(wc);
  attachContextMenu(wc);
  wc.on('dom-ready', () => rememberAccountEmail(wc));
});

function openAccountWindow(n) {
  // A single-account app has only Account 1; anything asking for another gets that one.
  if (!Number.isInteger(n) || n < 1 || n > WINDOW_SLOTS) n = 1;
  const existing = windows.get(n);
  if (existing && !existing.isDestroyed()) {
    focusWindow(existing);
    return existing;
  }

  // Where this slot's window sat last time, if it has ever been opened. Absent on a first
  // run, which keeps the old behaviour of opening maximized.
  // Saved zoom (window-restore.js). Position, size and maximized state come from
  // lib/window-place.js, which knows about monitors and only positions on X11.
  const geometry = getWindowGeometry(n);

  const partition = 'persist:account-' + n; // isolated, persistent cookie jar per account
  const sess = session.fromPartition(partition);
  spoofSession(sess, isFirstPartyHost);
  // Remember which partition this session belongs to so attachExternalLinkRouting can keep
  // any allowed child window (account switcher, SSO popup) in the same cookie jar.
  sess.__partition = partition;
  // Publish this slot's session when the user signs in here, so the other apps for the same
  // account can adopt it. Only Google apps publish; non-Google apps only ever adopt on demand.
  if (IS_GOOGLE_APP) sessionSync.attachSlot(n);

  // Reopen on the monitor and spot the user left it (see lib/window-place.js); maximized by
  // default, as before, when there is no saved place or its monitor is not connected.
  const place = windowPlace.savedPlace(n);
  // window-place only records on X11 (Wayland cannot position windows), so fall back to the
  // bounds restore.json already keeps rather than always reopening maximized — but only when
  // those bounds still sit on a connected display, so undocking never places a window off-screen.
  if (Object.keys(place).length === 0 && geometry && windowPlace.isBoundsVisible(geometry.bounds)) {
    Object.assign(place, geometry.bounds);
    place.__maximized = geometry.maximized !== false;
  }
  const wantMaximized = place.__maximized !== false;
  delete place.__maximized;
  const win = new BrowserWindow(Object.assign({
    width: 1280,
    height: 860,
    // Held back until the renderer has a first frame — see reveal() below.
    show: false,
    title: accountLabel(n) || APP_NAME + ' — Account ' + n,
    backgroundColor: windowBackground(),
    webPreferences: Object.assign({ partition }, STEALTH_WEBPREFS),
  }, place, APP_ICON ? { icon: APP_ICON } : {}));
  windowPlace.track(n, win);

  win.webContents.setUserAgent(CHROME_UA);

  // Link routing (target=_blank / pop-outs → Chrome, Google/SSO popups in-app) is attached
  // globally in 'web-contents-created' so it covers secondary account windows too.

  // 'ready-to-show' means the renderer has something to present, so the window never
  // appears mid-paint. But it is not guaranteed to fire — a load that stalls is exactly the
  // case this is guarding against — and a window that never appears is worse than one that
  // appears blank. So a deadline reveals it regardless; getting content INTO it is the
  // retry layer's job, not this one's.
  let revealTimer = null;
  const reveal = () => {
    if (revealTimer) { clearTimeout(revealTimer); revealTimer = null; }
    if (win.isDestroyed() || win.isVisible()) return;
    // Maximizing a hidden window is unreliable across Linux WMs, so re-assert it here where
    // the window is about to be mapped.
    if (wantMaximized && !win.isMaximized()) win.maximize();
    win.show();
  };
  revealTimer = setTimeout(reveal, REVEAL_DEADLINE_MS);
  win.once('ready-to-show', reveal);

  if (wantMaximized) win.maximize();
  windows.set(n, win);
  idleReloader.noteWindow(win);
  win.on('focus', () => idleReloader.noteFocus(win));
  noteWindowOpened(n);
  // Publish this slot's session once its page is up (Google apps only). The cookie-'changed'
  // listener in session-sync only fires on an interactive login or a rotation — cookies
  // restored from disk on a normal launch arrive with no event — so did-finish-load covers
  // startup; publish is hash-guarded so repeat loads are no-ops.
  if (IS_GOOGLE_APP) win.webContents.on('did-finish-load', () => sessionSync.publish(n));
  // Chromium zoom is per-origin, so applying the saved factor before the app page loads would
  // set it for about:blank / the sign-in host. Apply once the app's own URL is current (a
  // sign-in redirect reaches it later), and only once.
  let zoomApplied = false;
  const applySavedZoom = () => {
    if (zoomApplied || !geometry || typeof geometry.zoom !== 'number') return;
    if (win.isDestroyed() || !win.webContents || win.webContents.isDestroyed()) return;
    let href = '';
    try { href = win.webContents.getURL(); } catch (e) { return; }
    if (!isAppUrl(href, APP_URL, PATH_SCOPED)) return;
    win.webContents.setZoomFactor(geometry.zoom);
    zoomApplied = true;
  };
  win.webContents.on('did-finish-load', applySavedZoom);
  // Adopt a shared session ONLY if this window actually reaches Google sign-in — so the
  // Google apps (and Tidal's "continue with Google") pick up an existing session, while an
  // app that never authenticates through Google never has a Google session injected into its
  // jar. The trade for that scoping: a signed-out Google app flashes its login redirect once
  // before the session is adopted and it reloads, rather than painting pre-authenticated.
  sessionSync.watchAuthNavigation(n, win.webContents);
  win.loadURL(APP_URL, { userAgent: CHROME_UA })
    .catch((e) => logRecovery('account ' + n + ' load failed: ' + (e && e.message)));
  // Persist where the window sat and how far it was zoomed, so the next launch puts it back.
  const captureGeometry = () => {
    if (win.isDestroyed()) return;
    // getNormalBounds() is the un-maximized rectangle — a maximized window's getBounds()
    // would restore to a maximized-sized window when maximize is turned off again.
    const normal = win.getNormalBounds();
    // Only record zoom when the window is on the app's own page; closing a window while it
    // sits on accounts.google.com or an error document would otherwise overwrite saved zoom
    // with that page's default 1.0 factor.
    const prev = getWindowGeometry(n);
    let zoom = prev && typeof prev.zoom === 'number' ? prev.zoom : 1;
    if (win.webContents && !win.webContents.isDestroyed()) {
      try {
        if (isAppUrl(win.webContents.getURL(), APP_URL, PATH_SCOPED)) {
          zoom = win.webContents.getZoomFactor();
        }
      } catch (e) { /* keep prior zoom */ }
    }
    noteWindowGeometry(n, {
      maximized: win.isMaximized(),
      bounds: { x: normal.x, y: normal.y, width: normal.width, height: normal.height },
      zoom,
    });
  };
  win.on('close', captureGeometry);
  win.webContents.on('zoom-changed', () => {
    // zoom-changed reports the request, not the settled factor, so read it a beat later;
    // window-restore.js coalesces the writes, so a scroll burst costs one write.
    setTimeout(captureGeometry, 100);
  });
  win.on('closed', () => {
    if (revealTimer) { clearTimeout(revealTimer); revealTimer = null; }
    windows.delete(n);
    noteWindowClosed(n, [...windows.keys()].filter((i) => !windows.get(i).isDestroyed()));
  });
  return win;
}

// A handled link (mailto: in Gmail) gets a window of its own, sized like Gmail's pop-out
// compose. Loaded into the account window instead, Gmail's compose view filled the whole
// maximized window and replaced whatever the user had open there. Same session as slot n, so
// it sends as that account; not registered as a slot window, since it is not one.
function openHandledWindow(n, url) {
  const partition = 'persist:account-' + n;
  const sess = session.fromPartition(partition);
  spoofSession(sess, isFirstPartyHost);
  sess.__partition = partition;
  // Parented so the account window can't cover it: on a cold start the maximized account
  // window may reveal after this one does.
  const owner = windows.get(n);
  const win = new BrowserWindow(Object.assign({
    width: 760,
    height: 700,
    show: false,
    title: APP_NAME,
    backgroundColor: windowBackground(),
    webPreferences: Object.assign({ partition }, STEALTH_WEBPREFS),
  }, APP_ICON ? { icon: APP_ICON } : {},
  owner && !owner.isDestroyed() ? { parent: owner } : {}));
  win.webContents.setUserAgent(CHROME_UA);
  let revealTimer = null;
  const reveal = () => {
    if (revealTimer) { clearTimeout(revealTimer); revealTimer = null; }
    if (!win.isDestroyed() && !win.isVisible()) win.show();
  };
  revealTimer = setTimeout(reveal, REVEAL_DEADLINE_MS);
  win.once('ready-to-show', reveal);
  win.on('closed', () => { if (revealTimer) clearTimeout(revealTimer); });
  win.loadURL(url, { userAgent: CHROME_UA })
    .catch((e) => logRecovery('handled window load failed: ' + (e && e.message)));
  return win;
}
handlers.setOpener(openHandledWindow);

// A link another app handed over (lib/handoff.js) loads in Account 1's window -- the one a
// single-account app like Messenger has -- rather than a pop-out: it is the app's own page.
function openHandedLink(link) {
  const url = inAppUrl(link);
  const win = windows.get(1);
  if (!win || win.isDestroyed()) {
    openAccountWindow(1).loadURL(url, { userAgent: CHROME_UA })
      .catch((e) => logRecovery('handed link load failed: ' + (e && e.message)));
    return;
  }
  win.loadURL(url, { userAgent: CHROME_UA })
    .catch((e) => logRecovery('handed link load failed: ' + (e && e.message)));
  focusWindow(win);
}

// ACCOUNT_SLOTS is the bound, not an arbitrary ceiling: this used to scan to 50, which meant
// "New Account Window" past the sixth built a slot nothing else in the app could reach. The
// Accounts window only renders slots 1..ACCOUNT_SLOTS and accounts:save drops anything above
// it, so slot 7 could never be named — yet rememberAccountEmail happily persisted a detected
// address for it into the SHARED accounts.json, where every app then read it back forever.
// The write path and the UI path have to agree about how many slots exist.
//
// With every slot occupied this returns 1, and openAccountWindow focuses that window rather
// than opening anything — the honest outcome of "there is no free slot".
function nextFreeSlot() {
  for (let i = 1; i <= WINDOW_SLOTS; i++) {
    const w = windows.get(i);
    if (!w || w.isDestroyed()) return i;
  }
  return 1;
}

function openAccountsWindow() {
  // Re-read before the window renders: another app may have renamed a slot since this one
  // last loaded, and the window's rows are a snapshot taken at accounts:load.
  loadAccounts();
  const open = getAccountsWindow();
  if (open && !open.isDestroyed()) {
    focusWindow(open);
    return open;
  }
  const accountsWindow = new BrowserWindow(Object.assign({
    width: 720,
    height: 520,
    title: 'Accounts',
    backgroundColor: windowBackground(),
    // This is our own page, not Google's — so it gets the ordinary hardened defaults
    // rather than the stealth preferences the account windows need.
    webPreferences: {
      preload: path.join(__dirname, 'accounts-preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  }, APP_ICON ? { icon: APP_ICON } : {}));
  setAccountsWindow(accountsWindow);
  accountsWindow.setMenuBarVisibility(false);
  accountsWindow.loadFile(path.join(__dirname, 'accounts.html'))
    .catch((e) => logRecovery('accounts window load failed: ' + (e && e.message)));
  accountsWindow.on('closed', () => setAccountsWindow(null));
  return accountsWindow;
}

// These three are reachable from any renderer, so they are gated on being the Accounts window
// itself. The page is our own, but the channels are global: without the check a Google page
// (or an SSO popup) could rewrite the account names and routing of every slot.
function fromAccountsWindow(event) {
  return BrowserWindow.fromWebContents(event.sender) === getAccountsWindow();
}

ipcMain.handle('accounts:load', (event) => {
  if (!fromAccountsWindow(event)) throw new Error('accounts:load is only available from the Accounts window');
  return {
    reopenAccounts: getReopenAccounts(),
    single: WINDOW_SLOTS === 1,
    slots: Array.from({ length: WINDOW_SLOTS }, (unused, i) => {
      const n = i + 1;
      const cfg = accountConfig(n);
      const resolved = profileForSlot(n);
      return {
        n,
        name: cfg.name || '',
        chromeProfile: cfg.chromeProfile || PROFILE_AUTO,
        email: cfg.email || '',
        resolvedProfile: resolved ? resolved.name : '',
        openAtLaunch: getLaunchSlots().includes(n),
      };
    }),
    profiles: chromeProfiles(),
  };
});

ipcMain.handle('accounts:save', (event, incoming, launch) => {
  if (!fromAccountsWindow(event)) throw new Error('accounts:save is only available from the Accounts window');
  if (!Array.isArray(incoming)) return false;
  // Validate rather than trust: an ipcMain handler is reachable from any renderer, and a
  // profile directory that Chrome doesn't have would send links into a profile it invents.
  const profiles = chromeProfiles();
  const known = new Set(profiles.map((p) => p.dir));
  const touched = [];
  for (const row of incoming) {
    const n = Number(row && row.n);
    if (!Number.isInteger(n) || n < 1 || n > WINDOW_SLOTS) continue;
    const current = accountConfig(n);
    const requested = typeof row.chromeProfile === 'string' ? row.chromeProfile : PROFILE_AUTO;
    let profile;
    if (profiles.length === 0) {
      // The window had no profiles to offer, and accounts.html initialises its select from
      // the saved value — with no matching option it lands on "" and falls back to Auto. So
      // an Auto here means "the list was empty", not a decision to drop the pin: preserve it.
      // An explicit None is still a real choice (and routes the same way while the list is
      // empty, so honouring it costs nothing).
      profile = requested === PROFILE_NONE ? PROFILE_NONE : (current.chromeProfile || PROFILE_AUTO);
    } else {
      profile = requested;
      // Validate rather than trust: a profile directory Chrome no longer has would send
      // links into a profile it invents, so fall back to auto.
      if (profile !== PROFILE_AUTO && profile !== PROFILE_NONE && !known.has(profile)) profile = PROFILE_AUTO;
    }
    const name = typeof row.name === 'string' ? row.name.trim().slice(0, 64) : '';
    // The detected address is ours, not the renderer's — keep whatever we already learned.
    // Skip a row the user did not edit in THIS window. Compare against the snapshot the
    // window was rendered with (sent as origName/origProfile): comparing against the live
    // in-memory value would treat a sibling's newer on-disk change as "different" and write
    // this window's stale copy back over it. Fall back to the memory comparison if the
    // renderer did not send a snapshot.
    const origName = typeof row.origName === 'string' ? row.origName : null;
    const origProfile = typeof row.origProfile === 'string' ? row.origProfile : null;
    const untouched = origName !== null && origProfile !== null
      && row.name === origName && row.chromeProfile === origProfile;
    if (untouched) continue;
    if (name === (current.name || '') && profile === (current.chromeProfile || PROFILE_AUTO)) continue;
    accounts.set(n, Object.assign({}, current, { name, chromeProfile: profile }));
    touched.push(n);
  }
  // Include slots already dirty from a failed earlier write: a second Save with no edits
  // would otherwise compare equal to the in-memory map and skip them, reporting success
  // while nothing reached disk.
  const toWrite = new Set(touched);
  for (const n of getDirtySlots()) toWrite.add(n);
  const slotsToWrite = Array.from(toWrite);
  let saved = true;
  if (slotsToWrite.length > 0) saved = persistSlots(slotsToWrite);
  if (!saved) {
    // Dirty slots survive the watcher's reload (accounts.js); retry once and keep the
    // renderer informed so it does not close as if the write had landed.
    logRecovery('accounts save: could not persist (lock or I/O); retrying once');
    setTimeout(() => {
      if (!persistSlots(slotsToWrite)) logRecovery('accounts save: retry failed; changes kept in memory');
    }, 250);
  }
  // Startup choices are this app's own (window-restore.js), not the shared accounts.json.
  if (launch && typeof launch === 'object') {
    if (Array.isArray(launch.slots)) setLaunchSlots(launch.slots.map(Number));
    if (typeof launch.reopen === 'boolean') setReopenAccounts(launch.reopen);
  }
  // Fires the onChanged -> buildMenu callback itself; a second explicit buildMenu() here
  // rebuilt the whole menu twice per save.
  refreshAccountPresentation();
  return saved && getDirtySlots().length === 0;
});

ipcMain.on('accounts:close', (event) => {
  if (!fromAccountsWindow(event)) return;
  const win = getAccountsWindow();
  if (win && !win.isDestroyed()) win.close();
});

app.setName(APP_NAME);
// Windows requires an explicit AppUserModelId matching the Start Menu shortcut so Toast
// notifications are delivered and taskbar windows group properly.
if (IS_WIN) app.setAppUserModelId(APP_BUNDLE_ID || ('com.electron-apps.' + (APP_SLUG || 'app')));

// One process per app. macOS gives this for free (re-launching a .app just activates the
// running copy), but on Linux/Windows every click in the launcher would otherwise start a
// SECOND process pointed at the same per-account partition dirs — which Chromium's profile
// lock rejects, so the new copy comes up with broken storage. Instead, hand the request to
// the running instance and let it surface a window.
//
// The lock is taken before any of the startup side effects below: a process that is about
// to quit has no business reading files, watching directories, or starting the session-sync
// worker for profile dirs it does not own.
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  // Must follow setName: one of the stylesheet sources lives under userData.
  loadCustomCss();
  // Must follow setName: the preference file lives under userData, which is named after the app.
  loadAccounts();
  watchAccountsFile();
  // Single sign-on across the apps: sign into an account once, and the other apps for it adopt
  // the session. Google apps initialize eagerly so they publish and adopt at startup; non-Google
  // apps (Messenger, Apple Music, Tidal) initialize lazily only if a window actually navigates
  // to Google sign-in, avoiding keyring subprocesses and watchers on apps that never use Google.
  const syncCtx = {
    storeDir: path.join(ACCOUNTS_DIR, 'sessions'),
    emailForSlot: (n) => accountConfig(n).email,
    windowsForSlot: (n) => { const w = windows.get(n); return w ? [w] : []; },
    isIdpHost: isAuthHost,
    // A window on this app's own page is signed in -- if this app is a Google one. Its pages
    // are what a dead Google session never reaches, so they are the proof a session works.
    isAppPage: (url) => {
      if (!IS_GOOGLE_APP) return false;
      try {
        const h = new URL(url).hostname.toLowerCase();
        return h === APP_HOST || h.endsWith('.' + APP_HOST);
      } catch (e) { return false; }
    },
    loadHome: (wc) => wc.loadURL(APP_URL, { userAgent: CHROME_UA }).catch(() => {}),
    log: logRecovery,
  };
  if (IS_GOOGLE_APP) {
    sessionSync.init(syncCtx).catch((e) => logRecovery('session-sync init failed: ' + (e && e.message)));
  } else {
    sessionSync.initLazy(syncCtx);
  }
  loadThemePreference();
  loadRestoreState();
  applyColorScheme();
  // Before app ready on purpose: GTK reads GTK_THEME once, when the toolkit initializes.
  applyGtkTheme();
  watchPortalColorScheme();
  app.userAgentFallback = CHROME_UA;
  // Drop the Electron build flag that can taint requests.
  app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled');
  // X11 (XWayland) only on request (ELECTRON_APPS_X11=1). Under Wayland an app cannot position
  // its own window, so lib/window-place.js only takes effect on X11 -- but forcing X11 by
  // default was measured broken on 11-02 (Intel Arc, castlabs Electron 42): the GPU process
  // segfaulted at startup (exit_code=11) and no window ever drew (XGetWindowAttributes
  // failed), so every app failed to open.
  if (IS_LINUX && process.env.ELECTRON_APPS_X11 === '1') {
    app.commandLine.appendSwitch('ozone-platform', 'x11');
  }
  // Keep background timers/connections live ONLY for apps that need background notifications
  // or live sync (cfg.live: Gmail, Calendar, Messages, Messenger). Tasks, Keep, Tidal, and
  // Apple Music let Chromium throttle them when hidden/paused (Chromium keeps audible media
  // unthrottled automatically). Deliberately omits disable-backgrounding-occluded-windows so
  // covered windows do not keep compositing pixels in the GPU.
  if (cfg.live) {
    app.commandLine.appendSwitch('disable-background-timer-throttling');
    app.commandLine.appendSwitch('disable-renderer-backgrounding');
  }

  // Close the two would-be cycles described at the top of this file.
  menu.init({ openAccountWindow, nextFreeSlot, openAccountsWindow });
  theme.onChanged(buildMenu);
  accountsModule.onChanged(buildMenu);

  // Resolves once the first account windows exist (or startup failed). 'second-instance' can
  // fire while the Widevine wait is still pending, and a renderer created before the CDM is
  // installed never gets one for its whole life (see whenWidevineReady) — so it waits here
  // rather than creating a window early.
  let resolveStartup;
  const startupComplete = new Promise((resolve) => { resolveStartup = resolve; });

  // macOS delivers handled schemes (mailto: in Gmail) and custom URLs via 'open-url' rather
  // than process.argv; wait for startupComplete so Widevine and Account 1 are ready first.
  if (IS_MAC) {
    app.on('open-url', (event, url) => {
      event.preventDefault();
      startupComplete.then(() => {
        const target = handlers.handledUrl(url);
        if (target) { openHandledWindow(1, target); return; }
        try {
          if (isFirstPartyUrl(new URL(url))) openHandedLink(url);
        } catch (e) { /* ignore malformed URL */ }
      }).catch((e) => logRecovery('open-url handling failed: ' + (e && e.message)));
    });
  }

  app.on('second-instance', (event, argv) => {
    startupComplete.then(() => {
      // A handled link (mailto: in Gmail) goes to account 1, the account the app opens on.
      const target = handlers.handledUrlFromArgv(argv);
      if (target) { openHandledWindow(1, target); return; }
      const link = handoff.linkFromArgv(argv, isFirstPartyUrl);
      if (link) { openHandedLink(link); return; }
      // Prefer the lowest-numbered open account window (Account 1 when open). Launch opens
      // highest-slot-first so Account 1 ends up in front, so Map insertion order would
      // otherwise pick the highest slot.
      const open = [...windows.entries()]
        .filter(([, w]) => w && !w.isDestroyed())
        .sort((a, b) => a[0] - b[0]);
      if (open.length === 0) { openAccountWindow(nextFreeSlot()); return; }
      focusWindow(open[0][1]);
    }).catch((e) => logRecovery('second-instance handling failed: ' + (e && e.message)));
  });

  app.whenReady().then(async () => {
    await whenWidevineReady();
    // Populates the Help → About dialog. macOS fills this from the bundle's Info.plist,
    // but on Linux the About panel is empty unless it's set explicitly.
    app.setAboutPanelOptions(Object.assign({
      applicationName: APP_NAME,
      applicationVersion: app.getVersion(),
      version: 'Electron ' + process.versions.electron + ' / Chromium ' + process.versions.chrome,
      copyright: 'MIT — not affiliated with or endorsed by Google',
    }, APP_ICON ? { iconPath: APP_ICON } : {}));

    buildMenu();
    // Highest slot first, so Account 1 — the one a handled link goes to — ends up in front.
    takeLaunchSlots().reverse().forEach((n) => openAccountWindow(n));
    // The renderers above were created after the CDM wait, so 'second-instance' may proceed.
    resolveStartup();
    const launchTarget = handlers.handledUrlFromArgv(process.argv);
    if (launchTarget) openHandledWindow(1, launchTarget);
    const launchLink = handoff.linkFromArgv(process.argv, isFirstPartyUrl);
    if (launchLink) openHandedLink(launchLink);
    handoff.register();
    startMemoryReporting();
    startIdleReloadWatcher();

    // On the very first launch, fire one native notification so the OS registers this app
    // with its notification settings (macOS only lists apps under System Settings →
    // Notifications once they've notified; GNOME likewise only shows a per-app entry after
    // the first notification arrives).
    try {
      const marker = path.join(app.getPath('userData'), '.notif-registered');
      if (!fs.existsSync(marker) && Notification.isSupported()) {
        // Via showNotificationFor so the object is held in `live` until clicked/closed;
        // a bare Notification here left the banner up but dropped its activation.
        // Pass Account 1's window (if open) so clicking the banner raises it rather than
        // logging "no window left to focus" — this is the first banner a user tries.
        showNotificationFor(windows.get(1) || null, { title: APP_NAME, body: APP_NAME + ' notifications are enabled.' }, 'first-run');
        fs.writeFileSync(marker, '1');
      }
    } catch (e) { /* non-fatal */ }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        // macOS keeps the process alive with zero windows. Reopen the configured
        // "Open at launch" slots (or Account 1 if none are checked), highest first so
        // Account 1 ends up in front just like startup.
        const slots = getLaunchSlots();
        (slots.length ? slots : [1]).slice().reverse().forEach((n) => openAccountWindow(n));
      }
    });

    // After the machine wakes from sleep, a long-idle Google session can drop its live
    // connection (Calendar then shows "could not load the data"). Reload every window so
    // all open profiles refresh and resume firing notifications. Fires on macOS wake and
    // on Linux via logind's PrepareForSleep signal.
    //
    // 'resume' arrives well before the network does: reloading immediately used to strand
    // every window on ERR_INTERNET_DISCONNECTED, with nothing to recover it, so the whole
    // app sat dead until each window was reloaded by hand. recoverAfterResume() waits until
    // the origin actually answers before touching anything.
    powerMonitor.on('resume', () => recoverAfterResume('resume'));

    // Belt and braces: on a machine where 'resume' does not arrive (it comes from logind's
    // PrepareForSleep on Linux, and a session without that just never fires it), a long
    // sleep would otherwise leave every window holding a dead connection with nothing to
    // notice. Waking a laptop reliably produces a screen unlock, so treat that as the
    // backstop trigger. The reachability probe means a spurious unlock costs one HEAD
    // request, and the single-flight guard means a real wake does not recover twice.
    powerMonitor.on('unlock-screen', () => recoverAfterResume('unlock-screen'));
  }).catch((e) => {
    // Never leave 'second-instance' waiting on a startup that failed. Also do not leave an
    // invisible process holding the single-instance lock with no window and no `activate`
    // handler: try to open a window, and exit only if even that fails.
    logRecovery('startup failed: ' + (e && e.message));
    resolveStartup();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) openAccountWindow(1);
    });
    try {
      openAccountWindow(1);
    } catch (e2) {
      logRecovery('could not open a fallback window: ' + (e2 && e2.message));
      app.exit(1);
    }
  });
}

app.on('window-all-closed', () => {
  if (!IS_MAC) app.quit();
});

