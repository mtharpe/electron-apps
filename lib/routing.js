// Where a link opens: in-app, or handed to the user's real browser.
//
// Two separate gates, both required. setWindowOpenHandler covers window.open/target=_blank;
// will-navigate covers a top-frame navigation, which would otherwise replace the app with an
// outside site inside the stealth renderer -- spoofed fingerprint, granted permissions and all.
const path = require('path');
const fs = require('fs');
const { app, shell, BrowserWindow } = require('electron');
const { execFile, spawn } = require('child_process');
const { cfg, IS_MAC, IS_WIN, IS_LINUX, APP_HOST, APP_URL } = require('./config');
const { hasSuffix, pathUnder, logRecovery, parseHostList, isGoogleSignInHop,
  googleSurfaceAllowed } = require('./util');
const { slotOf, profileForSlot } = require('./accounts');
const { STEALTH_WEBPREFS } = require('./chromium');
const { openHandled, openWindow } = require('./handlers');
const { handOff } = require('./handoff');
const { focusFromNotification } = require('./notifications');

// First-party Google hosts for a GOOGLE app: anything else opens in the user's real browser.
// For any other app these are outside sites (see googleSurfaceAllowed); only Google's
// sign-in pages stay in-app there.
//
// Deliberately NOT here: googleapis.com and googleusercontent.com. Both serve content uploaded
// by other users (Drive/Photos/Apps Script HTML, `*.googleusercontent.com` attachment pages),
// so a page on one of them must not inherit this app's trusted-renderer status -- not for
// top-level loading, and above all not for the permission grants in chromium.js. They still
// work as SUBRESOURCES (an <img>, a fetch): routing only gates top-frame loads and popups.
const GOOGLE_HOST_SUFFIXES = [
  'google.com', 'gstatic.com',
];

// The Google hosts that get the permissions chromium.js grants WITHOUT a prompt (camera,
// microphone, clipboard-read, notifications, idle). Exact hosts, never a suffix: the suffixes
// above are right for what may LOAD in-app, but under them sit hosts that serve anyone's
// content -- script.googleusercontent.com runs any Apps Script web app, sites.google.com any
// Google Site, storage.googleapis.com any public bucket -- and a link to one, mailed to the
// user, opens in-app. A suffix match handed that page the camera unasked. So: the bundled
// apps' own hosts, Meet and Chat (where their calls and chats run), and accounts.google.com.
// Sign-in is there for consistency, not need: preload.js reports Notification.permission as
// "granted" on every page, and a permissions.query() saying otherwise on the sign-in page is
// the self-inconsistent client the "browser may not be secure" check looks for.
const GOOGLE_PERMISSION_HOSTS = [
  'mail.google.com', 'calendar.google.com', 'tasks.google.com', 'keep.google.com',
  'messages.google.com', 'meet.google.com', 'chat.google.com', 'accounts.google.com',
];

// The app's OWN registrable domain, derived from its URL: listen.tidal.com -> tidal.com.
// Naive last-two-labels, which is wrong for public suffixes like .co.uk (it would yield
// "co.uk" and match far too much) -- so it is only ever used to keep an app's own pages
// in-app, never to grant trust. A too-broad match there costs a page opening in the app
// instead of the browser, not a security boundary. isFirstPartyHost (permission grants)
// deliberately does NOT use it for exactly that reason; it compares the exact APP_HOST.
const APP_DOMAIN = (() => {
  const parts = APP_HOST.split('.').filter(Boolean);
  return parts.length >= 2 ? parts.slice(-2).join('.') : APP_HOST;
})();

// Extra first-party domains a service declares because its product spans more than one
// registrable domain. Messenger is the case that forced this: the app points at
// facebook.com, but Meta serves voice/video CALLS from messenger.com, so a call window opens
// on a domain that is not the app's own — and without this it would be treated as external
// and shoved to the browser, breaking the call entirely. Declared per service in
// services.conf (see the `related` field), carried in app-config.json, so generic code never
// hardcodes any vendor's second domain.
const APP_RELATED_HOSTS = parseHostList(cfg.related);

// Whether this app is itself Google's. The Google hosts are its product surface only then;
// for any other app they are outside content and belong in the browser (see
// googleSurfaceAllowed). Sign-in pages are the exception mayLoadInApp admits.
const IS_GOOGLE_APP = hasSuffix(APP_HOST, ['google.com']);

// URL path prefixes on the app's OWN registrable domain that stay in-app. Empty (the
// common case) means the entire domain stays in-app — Gmail on mail.google.com, Tidal on
// tidal.com, whatever. Non-empty is for a service tenanted inside a bigger site: Messenger
// lives on facebook.com but is only one narrow slice of it, so a click on a group post
// link inside a chat would otherwise navigate the app into the group page (same domain,
// treated as first-party) and leave the user stuck on Facebook proper inside "Messenger".
// With paths declared, only URLs whose pathname is under one of these prefixes ON THE
// APP'S REGISTRABLE DOMAIN count as first-party for its domain; everything else on that
// domain is handed to the real browser. RELATED hosts and SSO providers are matched by
// host and are unaffected by this scoping.
const APP_PATH_PREFIXES = parseHostList(cfg.paths);

function pathInAppScope(pathname) {
  // A percent-encoded separator or NUL hides a segment from the prefix test while the server
  // still decodes it into one (`/messages%2f..%2f..`), so a path-scoped app treats such a
  // path as OUT of scope. The result is the viewer/browser, never the account window.
  if (/%2f|%5c|%00/i.test(String(pathname || ''))) return false;
  return pathUnder(pathname, APP_PATH_PREFIXES);
}

// Kept in-app rather than pushed out to the browser. Google's hosts are here because four
// of the bundled apps are Google's and their UI spans several of them; the app's own domain
// is here because every app needs its own pages, and a Tidal wrapper that opened
// tidal.com links in Firefox would be useless -- sign-in alone would never complete; the
// declared related hosts cover a product split across two domains (Messenger's calls); and
// the app's domain may be path-scoped (see APP_PATH_PREFIXES) when the app is only a
// tenant of a larger site.
// The app URL is validated https. A per-link `http://<app-host>` must not load in the
// authenticated stealth renderer (or receive prompt-free permissions); loopback is exempt
// for local tooling.
function isLoopbackHost(host) {
  const h = String(host || '').toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1';
}
function isSecureForApp(u) {
  return u.protocol === 'https:' || (u.protocol === 'http:' && isLoopbackHost(u.hostname));
}

function isFirstPartyUrl(u) {
  if (!isSecureForApp(u)) return false;
  const host = u.hostname;
  if (googleSurfaceAllowed(host, APP_HOST)) return true;
  if (APP_RELATED_HOSTS.length > 0 && hasSuffix(host, APP_RELATED_HOSTS)) return true;
  if (!!APP_DOMAIN && hasSuffix(host, [APP_DOMAIN])) {
    return APP_PATH_PREFIXES.length === 0 || pathInAppScope(u.pathname);
  }
  return false;
}

// Hostname-only variant, for callers that only have an origin. Loses the path scoping, so
// it must never decide what LOADS in-app — within routing.js use isFirstPartyUrl. The
// permission handlers use it (see chromium.js): a permission check carries an origin, not a
// path.
//
// Deliberately narrower than isFirstPartyUrl: what may load in-app and what may open the
// camera unasked are different questions (see GOOGLE_PERMISSION_HOSTS). Only the exact app
// host, the explicitly declared `related` hosts, and Google's product hosts are granted.
// The naive APP_DOMAIN is NOT used here: last-two-labels turns an app on a multi-label public
// suffix (foo.co.uk) into "co.uk", which would hand camera/mic/clipboard to an entire public
// suffix. A non-Google app whose sign-in or player lives on a sibling subdomain declares it
// in `related` instead.
function isFirstPartyHost(host) {
  const h = String(host || '').toLowerCase();
  // Only Google apps treat Google's product hosts (Meet, Chat, Mail, ...) as first-party for
  // prompt-free permissions. accounts.google.com stays allowed on every app for sign-in
  // consistency with preload.js's Notification.permission spoof ("Continue with Google").
  if (IS_GOOGLE_APP && GOOGLE_PERMISSION_HOSTS.includes(h)) return true;
  if (h === 'accounts.google.com') return true;
  return (!!APP_HOST && hasSuffix(h, [APP_HOST]))
    || (APP_RELATED_HOSTS.length > 0 && hasSuffix(h, APP_RELATED_HOSTS));
}

// Redirect pages a site wraps outside links in, and the parameter holding the real target.
// Unwrapped before the link goes out, so the browser opens the destination rather than the
// redirector -- and, for Facebook's, so it is never mistaken for one of Facebook's own pages
// and opened in a viewer window (below).
const LINK_SHIMS = [
  { host: 'google.com', path: '/url', params: ['q', 'url'] }, // links inside emails, in Gmail
  { host: 'facebook.com', path: '/l.php', params: ['u'] }, // l./lm.facebook.com, in Messenger
];

// The real destination, or null when `u` is not a redirector.
function shimTarget(u) {
  for (const shim of LINK_SHIMS) {
    if (!hasSuffix(u.hostname, [shim.host]) || u.pathname !== shim.path) continue;
    for (const param of shim.params) {
      const target = u.searchParams.get(param);
      if (target) return target;
    }
    return u.href;
  }
  return null;
}

// Links that name the right page on the wrong host. messenger.com is where m.me links and
// links from elsewhere point, but the app is signed in on facebook.com only, so messenger.com
// shows its sign-in landing page (measured: m.me/<user> redirects to messenger.com/t/<id>/,
// then to messenger.com/login.php). The same thread on facebook.com opens signed in.
// messenger.com stays in-app as a related host regardless: calls are served from there.
const URL_REWRITES = [
  { host: 'messenger.com', path: /^\/(e2ee\/)?t\//, to: (u) => 'https://www.facebook.com/messages' + u.pathname },
];

// The rewritten URL, only when this app would load it in-app -- inert for every other app.
function rewriteFor(u) {
  for (const r of URL_REWRITES) {
    if (!hasSuffix(u.hostname, [r.host]) || !r.path.test(u.pathname)) continue;
    const to = r.to(u);
    try { if (isFirstPartyUrl(new URL(to))) return to; } catch (e) { /* not a URL */ }
  }
  return null;
}

// What a handed-over link (main.js) should load.
function inAppUrl(url) {
  try { return rewriteFor(new URL(url)) || url; } catch (e) { return url; }
}

// A path-scoped app's own pages outside its paths -- a reel or a shared post sent in a
// Messenger chat -- open in a window of their own, in-app and signed in, instead of going to
// the browser, where the user was rarely signed in to see them. The account window still
// never leaves its paths, which is what they exist for. The viewer may go anywhere on the
// domain: a /share/ link redirects to wherever the post lives (/reel/…, /<user>/posts/…),
// which no prefix list can predict.
const viewers = new WeakSet();

function opensInViewer(u) {
  return APP_PATH_PREFIXES.length > 0
    && isSecureForApp(u)
    && !!APP_DOMAIN && hasSuffix(u.hostname, [APP_DOMAIN])
    && !pathInAppScope(u.pathname)
    && !shimTarget(u);
}

// slot+URL -> that viewer's webContents. A repeated click on the same /share/ link should
// bring the window already showing it forward instead of stacking duplicates; a page can
// fire these repeatedly. Bounded by count: past the cap the oldest KEY stops being tracked
// (the window itself is left alone -- closing something the user may be reading is worse
// than losing a dedupe hit), which is enough to keep a hostile page from growing it without
// limit.
const viewerBySlotUrl = new Map();
const VIEWER_CACHE_MAX = 16;
// Bound LIVE windows, not just map keys: each distinct out-of-scope URL opens a real window
// in the signed-in session, so a page (or an embedded frame) could otherwise spawn them
// without limit by calling window.open or pushing state.
const VIEWER_MAX_WINDOWS = 8;

function openViewer(url, slot) {
  const key = (slot || 1) + '\n' + url;
  const existing = viewerBySlotUrl.get(key);
  if (existing && !existing.isDestroyed()) {
    const win = BrowserWindow.fromWebContents(existing);
    if (win) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      return;
    }
  }
  // Past the live-window cap, send the link to the browser rather than opening another
  // signed-in window. Never close a window the user may be reading.
  let live = 0;
  for (const wc of viewerBySlotUrl.values()) {
    if (wc && !wc.isDestroyed()) live++;
  }
  if (live >= VIEWER_MAX_WINDOWS) {
    let detail = '?';
    try { detail = scopedDetail(new URL(url)); } catch (e) { /* keep '?' */ }
    logRecovery('viewer window cap reached; opening in browser: ' + detail);
    openInChrome(url, slot);
    return;
  }
  const win = openWindow(slot, url);
  if (!win) { openInChrome(url, slot); return; }
  viewers.add(win.webContents);
  viewerBySlotUrl.set(key, win.webContents);
  win.webContents.once('destroyed', () => {
    if (viewerBySlotUrl.get(key) === win.webContents) viewerBySlotUrl.delete(key);
  });
  if (viewerBySlotUrl.size > VIEWER_CACHE_MAX) {
    const oldest = viewerBySlotUrl.keys().next();
    if (!oldest.done && oldest.value !== key) viewerBySlotUrl.delete(oldest.value);
  }
  try {
    logRecovery('opened viewer window for ' + scopedDetail(new URL(url)));
  } catch (e) {
    // unparseable URL: openWindow already accepted it, so say nothing more than that.
    logRecovery('opened viewer window');
  }
}

// Enterprise SSO / identity-provider domains. Corporate Google Workspace sign-in commonly
// redirects to a third-party IdP (Okta, Microsoft Entra, Ping, Duo, etc.) — frequently in a
// popup window. Those popups must stay IN-APP, in the same session/cookie jar, so the SSO
// flow can complete and hand control back to Google; if they were pushed out to the external
// browser the login would break (different cookies, can't close/postback to the opener).
const IDP_HOST_SUFFIXES = [
  // Okta
  'okta.com', 'oktapreview.com', 'okta-emea.com', 'oktacdn.com', 'okta-gov.com',
  // Microsoft Entra ID / Azure AD
  'microsoftonline.com', 'microsoftonline-p.com', 'login.microsoft.com',
  'login.live.com', 'msftauth.net', 'msauth.net',
  // Ping Identity
  'pingidentity.com', 'pingone.com',
  // OneLogin
  'onelogin.com',
  // Duo Security (MFA)
  'duosecurity.com',
  // Auth0
  'auth0.com',
  // JumpCloud
  'jumpcloud.com',
  // CyberArk Identity (formerly Idaptive)
  'idaptive.app', 'cyberark.cloud',
];

// Companies often host SSO on a vanity domain (e.g. login.example.com) no built-in list can
// predict. Let users add their own suffixes WITHOUT rebuilding: a comma/space-separated env
// var (ELECTRON_APPS_AUTH_DOMAINS) and/or a JSON array at <userData>/auth-domains.json. Read
// once at startup.
//
// GOOGLE_APP_AUTH_DOMAINS is the pre-rename spelling, still honoured so an existing setup
// does not silently lose its suffixes the first time it runs a rebuilt app. Consulted only
// when the current name is unset; drop it once nobody is on a build older than this one.
function loadExtraAuthSuffixes() {
  const out = [];
  try {
    const env = process.env.ELECTRON_APPS_AUTH_DOMAINS || process.env.GOOGLE_APP_AUTH_DOMAINS;
    if (env) out.push(...env.split(/[,\s]+/));
  } catch (e) { /* ignore */ }
  try {
    const f = path.join(app.getPath('userData'), 'auth-domains.json');
    if (fs.existsSync(f)) {
      const arr = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (Array.isArray(arr)) out.push(...arr);
    }
  } catch (e) { /* malformed file is non-fatal */ }
  return out
    .map((s) => String(s || '').trim().toLowerCase().replace(/^\.+/, ''))
    .filter(Boolean);
}
// Resolved on first use, not at require time. In the single-file version this ran after
// app.setName(); as a module it would run before it, and app.getPath('userData') is only
// correct once the app has been named -- so the file would be looked for in the wrong
// directory, and finding nothing there looks exactly like the normal empty case.
// Still read once and cached, which is all the original promised.
let extraAuthSuffixes = null;
function getExtraAuthSuffixes() {
  if (extraAuthSuffixes === null) extraAuthSuffixes = loadExtraAuthSuffixes();
  return extraAuthSuffixes;
}

function isAuthHost(host) {
  return hasSuffix(host, IDP_HOST_SUFFIXES) || hasSuffix(host, getExtraAuthSuffixes());
}

// The built-in list names whole registrable domains, and anyone can register a tenant under
// them: a free Okta or Auth0 account is evil.okta.com / evil.auth0.com, and it can serve a
// pixel-perfect Google sign-in. Admitted on its host alone, a link to one -- in an email, a
// text, a calendar event -- opened IN-APP, in the account's persistent session, looking
// exactly like the app's own SSO popup. So a built-in IdP host is only let in when the page
// sending the window there is a sign-in page: that is where an SSO hand-off starts, and the
// content an attacker's link sits in -- an inbox, a thread, an event -- is not one. Suffixes
// the user configured (auth-domains.json, ELECTRON_APPS_AUTH_DOMAINS) name their own tenant
// or vanity domain, so those stay admitted from anywhere, as before. That is the opt-in for
// a hand-off this cannot see as sign-in, such as an app calling its IdP from its main page.
//
// What counts as a sign-in page:
//  - an IdP page itself, so a flow that hops between them (Okta -> Duo -> Okta) keeps going;
//  - on Google's hosts, only Google's sign-in: all of accounts.google.com, and the Workspace
//    SSO paths on www.google.com (/a/<domain>/ServiceLogin and the SAML ACS, the legacy
//    /accounts/). Not the rest of www.google.com, which serves search results whose links
//    anyone can influence, and no other Google host: under GOOGLE_HOST_SUFFIXES sit hosts
//    that serve anyone's content (sites.google.com, storage.googleapis.com), where a path is
//    not Google's to name;
//  - any other app's own (first-party) page whose host or FIRST path segment names sign-in:
//    login.tidal.com, auth.example.com, linear.app/login, slack.com/signin. Products name
//    their login pages that way and not their content, which tells the two apart with no
//    per-app list. The first segment only, because deeper segments are where content carries
//    user-chosen names -- a repo, a playlist or a username called "login".
const GOOGLE_SIGN_IN_PATHS = { 'www.google.com': ['a', 'accounts'] };
const SIGN_IN_HOST_LABELS = new Set([
  'login', 'logon', 'signin', 'auth', 'sso', 'id', 'identity', 'account', 'accounts',
]);
const SIGN_IN_SEGMENT_RE = /^(?:log-?in|log_in|logon|sign-?in|sign_in|signon|sso|saml|auth|oauth2?|openid|oidc|authorize|sessions?)(?:\.(?:php|html?|aspx?|jsp|do|action))?$/i;

function isSignInPage(p) {
  if (!p || (p.protocol !== 'https:' && p.protocol !== 'http:')) return false;
  const host = p.hostname.toLowerCase();
  if (isAuthHost(host)) return true;
  const first = (p.pathname.split('/')[1] || '').toLowerCase();
  if (hasSuffix(host, GOOGLE_HOST_SUFFIXES)) {
    return host === 'accounts.google.com' || (GOOGLE_SIGN_IN_PATHS[host] || []).includes(first);
  }
  if (!isFirstPartyUrl(p)) return false;
  return SIGN_IN_HOST_LABELS.has(host.split('.')[0]) || SIGN_IN_SEGMENT_RE.test(first);
}

// The page a navigation or popup comes from, judged by its TOP frame -- what the user is
// looking at -- so an iframe inside content cannot vouch for itself. A popup still on
// about:blank (opened empty, then driven by its opener) has no page of its own, so its opener
// answers for it.
function requestingPage(wc, frame) {
  const candidates = [];
  try { if (frame) candidates.push((frame.top || frame).url); } catch (e) { /* frame gone */ }
  try { candidates.push(wc.getURL()); } catch (e) { /* destroyed */ }
  try { if (wc.opener) candidates.push((wc.opener.top || wc.opener).url); } catch (e) { /* gone */ }
  for (const s of candidates) {
    try {
      const p = new URL(s);
      if (p.protocol === 'https:' || p.protocol === 'http:') return p;
    } catch (e) { /* try the next */ }
  }
  return null;
}

// Open external links (e.g. links inside emails) in the user's Chrome browser, falling
// back to the system default browser if Chrome isn't installed.
//
// macOS resolves "Google Chrome" by bundle name via `open -a`; Linux has no such lookup,
// so we probe PATH for the usual Chrome/Chromium executables ourselves. Either way the
// last resort is shell.openExternal (LaunchServices / xdg-open), which honours whatever
// the user actually set as their default browser. ELECTRON_APPS_BROWSER overrides the probe
// with an explicit command for anyone who wants a different browser (or a flatpak wrapper);
// GOOGLE_APP_BROWSER is the pre-rename spelling and is still honoured as a fallback.
const LINUX_BROWSERS = [
  'google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser',
  'brave-browser', 'microsoft-edge',
  // Flatpak installs, by app ID. Tried after the native names so a distro package wins.
  'com.google.Chrome', 'org.chromium.Chromium', 'com.brave.Browser', 'com.microsoft.Edge',
];

// Flatpak exports a launcher per app here, but nothing puts these directories on PATH for a
// process GNOME starts — and an immutable host (Vanilla OS, Silverblue) may have Chrome ONLY
// as a Flatpak and no xdg-open either, so shell.openExternal goes nowhere. Measured: every
// external link was silently dropped. The exported launcher is `flatpak run <id> "$@"`, so
// --profile-directory reaches Chrome intact.
const FLATPAK_EXPORT_DIRS = [
  path.join(process.env.XDG_DATA_HOME || path.join(app.getPath('home'), '.local/share'), 'flatpak/exports/bin'),
  '/var/lib/flatpak/exports/bin',
];

const WINDOWS_BROWSERS = (() => {
  if (!IS_WIN) return [];
  const roots = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean);
  const rels = [
    path.join('Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join('Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join('BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
  ];
  const out = [];
  for (const rel of rels) {
    for (const root of roots) out.push(path.join(root, rel));
  }
  return out;
})();

// Resolve the browser command ONCE, by looking for an executable on PATH — deliberately
// not by spawning and watching the exit code. A browser launched into a fresh instance
// doesn't exit until the user quits it, so an exit-code fallback would sit armed for
// hours and then re-open a long-forgotten link in a second browser.
function findExecutable(names, extraDirs) {
  const mode = IS_WIN ? fs.constants.F_OK : fs.constants.X_OK;
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean)
    .concat(extraDirs || []);
  for (const name of names) {
    // An absolute/relative path in ELECTRON_APPS_BROWSER (or WINDOWS_BROWSERS) is used as given.
    if (name.includes(path.sep) || (IS_WIN && name.includes('/'))) {
      try { fs.accessSync(name, mode); return name; } catch (e) { continue; }
    }
    for (const dir of dirs) {
      const full = path.join(dir, name);
      try { fs.accessSync(full, mode); return full; } catch (e) { /* keep looking */ }
    }
  }
  return null;
}

function resolveBrowser() {
  const explicit = String(process.env.ELECTRON_APPS_BROWSER || process.env.GOOGLE_APP_BROWSER || '').trim();
  const names = explicit ? [explicit] : (IS_MAC ? [] : IS_WIN ? WINDOWS_BROWSERS : LINUX_BROWSERS);
  return findExecutable(names, IS_LINUX ? FLATPAK_EXPORT_DIRS : []);
}
const BROWSER_CMD = resolveBrowser();

// shell.openExternal on Linux is xdg-open, which an immutable host need not have (Vanilla OS
// does not). gio honours the same mimeapps.list defaults, so it stands in when xdg-open is
// missing — without it a mailto: link does nothing at all.
const GIO_CMD = (IS_LINUX && !findExecutable(['xdg-open'])) ? findExecutable(['gio']) : null;

// shell.openExternal returns a promise, and an unhandled rejection is fatal in Node 22 —
// measured: with no OS opener (headless host, container, immutable distro) an external link
// took the whole app down. The opener is exactly the thing that can fail, so never let it hang.
function openExternalQuietly(url) {
  try {
    const p = shell.openExternal(url);
    if (p && typeof p.catch === 'function') {
      p.catch((e) => logRecovery('could not open external link: ' + (e && e.message)));
    }
  } catch (e) {
    logRecovery('could not open external link: ' + (e && e.message));
  }
}

function openWithSystem(url) {
  if (!GIO_CMD) { openExternalQuietly(url); return; }
  try {
    const child = spawn(GIO_CMD, ['open', url], { detached: true, stdio: 'ignore' });
    child.on('error', () => openExternalQuietly(url));
    child.unref();
  } catch (e) {
    openExternalQuietly(url);
  }
}

// --profile-directory is a Chromium switch. Handing it to a browser that doesn't understand
// it (Firefox, or anything set via ELECTRON_APPS_BROWSER) would at best be ignored and at worst
// be treated as a URL, so it is only ever passed to a browser known to take it.
const CHROMIUM_BROWSER_RE = /(^|[^a-z])(chrome|chromium|brave|msedge|microsoft[-.]edge|vivaldi|opera)([^a-z]|$)/i;

function browserTakesProfileFlag() {
  return !!BROWSER_CMD && CHROMIUM_BROWSER_RE.test(path.basename(BROWSER_CMD));
}

// Every URL that reaches openInChrome is page-controlled — Gmail's google.com/url?q= redirector
// is unwrapped by pulling q out of a URL anyone can write into an email — and shell.openExternal
// hands it to the OS opener unchanged. So a non-web scheme is only passed on if it is one a
// user plainly means to click. Anything else is dropped: file: opens local files, smb:/afp:
// make macOS mount a remote share (leaking the user's IP and, on some setups, credentials),
// and custom handlers (vscode:, ms-*:, ...) are each their own attack surface.
const EXTERNAL_SCHEMES = new Set(['mailto:', 'tel:']);

// Non-web schemes that are the page's own machinery rather than a destination: the blank
// document a call window starts as, blob: downloads, data: URLs. The only ones kept in-app.
const IN_APP_SCHEMES = new Set(['about:', 'blob:', 'data:']);

function schemeOf(url) {
  try { return new URL(url).protocol.toLowerCase(); } catch (e) { return ''; }
}

// slot is the account window the link came from; its mapped Chrome profile decides where
// the URL lands. Without one, the URL is handed over bare and Chrome uses its focused
// window — the old behaviour, kept as the fallback rather than guessing.
function openInChrome(url, slot) {
  if (!/^https?:\/\//i.test(url || '')) {
    // A scheme this app handles itself (mailto: in Gmail) stays in the account it came from.
    if (openHandled(url, slot)) return;
    if (EXTERNAL_SCHEMES.has(schemeOf(url))) openWithSystem(url);
    else if (url) logRecovery('refused to open external scheme: ' + (schemeOf(url) || '?'));
    return;
  }
  // Another installed app's link (a Messenger thread, from Gmail) goes to that app.
  if (handOff(url, (u) => openInBrowser(u, slot))) return;
  openInBrowser(url, slot);
}

function openInBrowser(url, slot) {
  const profile = slot ? profileForSlot(slot) : null;
  // macOS: resolve Chrome by bundle name, falling back to the default browser. `open`
  // exits as soon as it hands off, so its exit code is a safe success signal here.
  if (IS_MAC && !BROWSER_CMD) {
    // -n plus --args is the only way to get a switch through `open`; without a profile
    // there is nothing to pass, so the simpler form (which reuses a running Chrome) stands.
    const args = profile
      ? ['-na', 'Google Chrome', '--args', '--profile-directory=' + profile.dir, url]
      : ['-a', 'Google Chrome', url];
    execFile('open', args, (err) => {
      if (err) openExternalQuietly(url);
    });
    return;
  }
  if (!BROWSER_CMD) { openWithSystem(url); return; }
  const args = (profile && browserTakesProfileFlag())
    ? ['--profile-directory=' + profile.dir, url]
    : [url];
  // Detached + unref'd so a browser we cold-start isn't tied to this app's lifetime
  // (quitting the app must not take the user's browser window down with it).
  try {
    const child = spawn(BROWSER_CMD, args, { detached: true, stdio: 'ignore' });
    child.on('error', () => openWithSystem(url));
    child.unref();
  } catch (e) {
    openWithSystem(url);
  }
}

// target=_blank / pop-outs: open links inside emails & calendar events (and any external link)
// in Chrome; keep the app's own Google UI (compose pop-outs, sign-in) AND enterprise SSO popups
// (Okta, Entra, etc.) in-app & isolated so corporate sign-in completes in-session.
//
// Registered on EVERY webContents via 'web-contents-created' — NOT just the first account
// window. Switching accounts in Gmail/Calendar opens the next account in a NEW window (via the
// 'allow' branch below); that window needs the handler too, or clicking a link in it falls
// through to Electron's default (a dead in-app window) instead of opening the real browser.
// The new window inherits its opener's persist:account-N session; we tag that session with
// __partition (see openAccountWindow) so the allowed child stays in the same cookie jar.
// True if a URL may load IN-APP: the app's own first-party hosts (path-scoped when the
// service declared paths), the user's configured SSO suffixes, the built-in SSO providers
// when `from` -- the requesting page -- is a sign-in page (see isSignInPage), and, in a
// viewer window (see opensInViewer), the rest of the app's domain. Everything else belongs
// in the user's real browser.
function mayLoadInApp(u, wc, from) {
  if (!isSecureForApp(u)) return false;
  if (isFirstPartyUrl(u)) return true;
  // A non-Google app still meets Google at its sign-in pages ("Continue with Google").
  // Pushed out to the browser, that flow finishes in a different cookie jar and never
  // returns; isSignInPage admits only accounts.google.com and www.google.com's SSO paths,
  // never the content hosts under google.com.
  if (!IS_GOOGLE_APP && hasSuffix(u.hostname, GOOGLE_HOST_SUFFIXES) && isSignInPage(u)) return true;
  // Google's cross-domain cookie hop at the end of sign-in (see isGoogleSignInHop).
  if (isGoogleSignInHop(u)) return true;
  if (hasSuffix(u.hostname, getExtraAuthSuffixes())) return true;
  if (hasSuffix(u.hostname, IDP_HOST_SUFFIXES) && isSignInPage(from)) return true;
  return !!wc && viewers.has(wc) && !!APP_DOMAIN
    && hasSuffix(u.hostname, [APP_DOMAIN]) && !shimTarget(u);
}

// A signed-out window does not always land on sign-in. Calendar, opened in a fresh account
// slot, redirects to its marketing page on workspace.google.com, whose "Sign in" is a
// target=_blank link to accounts.google.com?continue=https://calendar.google.com/... — so
// sign-in finished in a SECOND window while the first sat on the marketing page.
//
// So: when a window has been sent off the app's own host and a plain link click there would
// bring it back to the app (the app's URL rides along as the return address, as every
// sign-in flow's continue/redirect parameter does), take the click in this window. Scoped
// to link clicks — a scripted window.open (disposition 'new-window') is how an SSO popup
// reports back to its opener, and that must stay a popup. Inside the app nothing changes:
// the opener's own host fails the first test.
// The return address is PARSED, never substring-matched. The old test asked whether the
// decoded URL contained "//<app host>/" anywhere, so a crafted URL that merely mentioned
// that text in a query (or a path) could pull an outside click into the app window.
const RETURN_PARAMS = ['continue', 'redirect', 'next', 'url'];

function targetIsAppHost(value) {
  try { return hasSuffix(new URL(value).hostname, [APP_HOST]); } catch (e) { return false; }
}

function leadsBackToApp(wc, u, disposition, from) {
  if (disposition !== 'foreground-tab' && disposition !== 'background-tab') return false;
  if (!APP_HOST) return false;
  if (!mayLoadInApp(u, wc, from)) return false;
  let here;
  try { here = new URL(wc.getURL()).hostname; } catch (e) { return false; }
  if (hasSuffix(here, [APP_HOST])) return false;
  for (const name of RETURN_PARAMS) {
    const value = u.searchParams.get(name);
    if (!value) continue;
    if (targetIsAppHost(value)) return true;
    // Some sign-in flows double-encode the return parameter; decode one layer and re-check.
    try {
      const decoded = decodeURIComponent(value);
      if (decoded !== value && targetIsAppHost(decoded)) return true;
    } catch (e) { /* malformed percent-encoding */ }
  }
  return targetIsAppHost(u.href);
}

// Same-origin redirects that keep an in-progress auth flow moving without letting a path-scoped
// app's main window escape its paths into general site content (e.g. Facebook /groups/...).
const AUTH_REDIRECT_SEGMENT_RE = /^(?:checkpoint|two_?factor|two_?step_verification|recover|security|logout)(?:\.php)?$/i;
function sameOriginRedirectAllowed(wc, u, from) {
  let cur;
  try { cur = new URL(wc.getURL()); } catch (e) { return false; }
  if (cur.origin !== u.origin) return false;
  if (APP_PATH_PREFIXES.length === 0 || !hasSuffix(u.hostname, [APP_DOMAIN])) return true;
  if (isSignInPage(from || cur)) return true;
  const first = (cur.pathname.split('/')[1] || '').toLowerCase();
  return AUTH_REDIRECT_SEGMENT_RE.test(first);
}

// Undo a navigation that could not be cancelled. Every entry already in history was admitted
// by the same gate, so going back cannot land on something this would reject again.
function stepBack(wc) {
  try {
    const nav = wc.navigationHistory;
    if (nav && nav.canGoBack()) { nav.goBack(); return; }
    wc.loadURL(APP_URL).catch((e) => logRecovery('step-back load failed: ' + (e && e.message)));
  } catch (e) { /* window gone; nothing to undo */ }
}

function attachExternalLinkRouting(wc) {
  // Allow a popup in-app, keeping it in the opener's account session/cookie jar.
  const allowInApp = () => {
    const part = wc.session && wc.session.__partition;
    const webPreferences = part
      ? Object.assign({ partition: part }, STEALTH_WEBPREFS)
      : STEALTH_WEBPREFS;
    return { action: 'allow', overrideBrowserWindowOptions: { webPreferences } };
  };

  wc.setWindowOpenHandler(({ url, disposition }) => {
    // Resolved per click, not captured once: the slot's Chrome profile can change from the
    // Accounts window while these handlers stay attached.
    const slot = slotOf(wc);
    try {
      const u = new URL(url);
      const from = requestingPage(wc);
      // Unwrap a redirector BEFORE the return-address test: a google.com/url whose target is
      // the app must go to the browser, not be pulled in as a "return address".
      const earlyShim = shimTarget(u);
      if (earlyShim) {
        openInChrome(earlyShim, slot);
        return { action: 'deny' };
      }
      if (leadsBackToApp(wc, u, disposition, from)) {
        wc.loadURL(url).catch((e) => logRecovery('return-to-app load failed: ' + (e && e.message)));
        return { action: 'deny' };
      }
      // A popup with no http(s) scheme — about:blank, blob:, data: — is the app opening a
      // child window it will DRIVE itself, not a navigation to somewhere. Messenger opens
      // voice/video CALL windows as about:blank and then navigates them to the real call URL;
      // shoving that to the browser (what shell.openExternal did with 'about:blank') opens a
      // dead blank tab and the call never fires. Keep it in-app; the follow-on navigation to
      // the real URL is gated by will-navigate below (messenger.com is first-party now, so it
      // stays). will-navigate lets the same schemes pass — this makes window.open agree.
      // Named, not "anything that isn't http(s)": file: and custom schemes are not machinery.
      if (IN_APP_SCHEMES.has(u.protocol)) return allowInApp();
      const rewritten = rewriteFor(u);
      if (rewritten) {
        wc.loadURL(rewritten).catch((e) => logRecovery('rewritten popup load failed: ' + (e && e.message)));
        return { action: 'deny' };
      }
      if (u.protocol !== 'http:' && u.protocol !== 'https:') {
        logExternalRoute('popup', url);
        openInChrome(url, slot);
        return { action: 'deny' };
      }
      if (mayLoadInApp(u, wc, from)) return allowInApp();
      if (opensInViewer(u)) {
        openViewer(url, slot);
        return { action: 'deny' };
      }
    } catch (e) { /* fall through to Chrome */ }
    // A window that is not focused cannot have had a link clicked in it, so an outside link
    // opened from one is the page reacting to a notification click. Google Messages opens a
    // text's link that way: the click sent the link to Chrome, which came forward, and the
    // conversation stayed behind. Bring the app forward instead; the link is in the thread.
    // Windows shares Linux's page-notification click path (preload.js), so both get this.
    const win = BrowserWindow.fromWebContents(wc);
    if (!IS_MAC && win && !win.isFocused()) {
      focusFromNotification(win, 'link');
      return { action: 'deny' };
    }
    logExternalRoute('popup', url);
    openInChrome(url, slot);
    return { action: 'deny' };
  });

  // setWindowOpenHandler only covers window.open / target=_blank. A TOP-FRAME navigation to
  // an outside site — a plain <a> with no target, a JS location= , a form post — would
  // otherwise replace the app with that site IN the stealth renderer, which still carries the
  // spoofed Chrome fingerprint and the granted permissions (clipboard-read, notifications).
  // So gate main-frame navigation the same way: first-party and SSO hosts load in-app,
  // anything else is denied here and handed to the real browser instead.
  wc.on('will-navigate', (event) => {
    const url = event.url;
    // A subframe navigation cannot replace the app; only the main frame is our business.
    if (event.isMainFrame === false) return;
    // No URL at all never means "allow": cancel the navigation rather than let Electron's
    // default (load it) stand. These events always carry a URL; this is the fail-closed branch.
    if (!url) { event.preventDefault(); return; }
    let u;
    try { u = new URL(url); } catch (e) { event.preventDefault(); return; }
    // about:/blob:/data: are in-app machinery (the initial blank document, blob downloads) —
    // never send them out. Any other non-web scheme falls through to openInChrome, which
    // passes mailto:/tel: to the OS and refuses the rest (file:, smb:, custom handlers).
    if (IN_APP_SCHEMES.has(u.protocol)) return;
    const rewritten = rewriteFor(u);
    if (rewritten) {
      event.preventDefault();
      wc.loadURL(rewritten).catch((e) => logRecovery('rewritten navigate load failed: ' + (e && e.message)));
      return;
    }
    // Before the in-app early-return, matching the popup handler: google.com/url is on a
    // first-party host, so without this a redirector a page navigated itself to would load
    // in-app instead of being unwrapped and handed out.
    const shim = shimTarget(u);
    if (shim) { event.preventDefault(); openInChrome(shim, slotOf(wc)); return; }
    if ((u.protocol === 'http:' || u.protocol === 'https:')
      && mayLoadInApp(u, wc, requestingPage(wc, event.initiator))) return; // first-party / SSO
    event.preventDefault();
    if (opensInViewer(u)) { openViewer(url, slotOf(wc)); return; }
    logExternalRoute('navigate', url);
    openInChrome(url, slotOf(wc));
  });

  // Neither handler sees a server redirect, which is how an m.me link reaches messenger.com.
  // A redirect is page- or server-issued and can change origin mid-navigation, so it gets the
  // same gate as will-navigate: rewrite first, then allow first-party/auth/viewer loads, and
  // send everything else out. Same-origin redirects are always allowed -- Facebook's login
  // bounces between paths on its own host, and that is not the escape being defended against
  // (the target is a CROSS-origin hop into a host mayLoadInApp rejects).
  wc.on('will-redirect', (event) => {
    const url = event.url;
    if (event.isMainFrame === false) return;
    if (!url) { event.preventDefault(); return; }
    let u;
    try { u = new URL(url); } catch (e) { event.preventDefault(); return; }
    // Same machinery schemes as will-navigate: a server redirect naming one is not a
    // destination, and openInChrome would refuse it.
    if (IN_APP_SCHEMES.has(u.protocol)) return;
    const rewritten = rewriteFor(u);
    if (rewritten) {
      event.preventDefault();
      wc.loadURL(rewritten).catch((e) => logRecovery('rewritten redirect load failed: ' + (e && e.message)));
      return;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      event.preventDefault();
      openInChrome(url, slotOf(wc));
      return;
    }
    // Same early unwrap as will-navigate: a redirect to google.com/url (or Facebook's
    // l.php) is on a first-party host, so without this the redirector itself loads in the
    // stealth renderer for one hop before its own 302 is routed out.
    const shim = shimTarget(u);
    if (shim) { event.preventDefault(); openInChrome(shim, slotOf(wc)); return; }
    const from = requestingPage(wc, null);
    if (mayLoadInApp(u, wc, from) || sameOriginRedirectAllowed(wc, u, from)) return;
    event.preventDefault();
    if (opensInViewer(u)) { openViewer(url, slotOf(wc)); return; }
    logExternalRoute('redirect', url);
    openInChrome(url, slotOf(wc));
  });

  // will-navigate never fires for a same-document navigation (history.pushState), and that is
  // how single-page sites move between their own pages — Facebook's router took a Groups link
  // clicked inside Messenger to /groups/feed/ in the app, with will-navigate never consulted.
  // Such a navigation cannot be cancelled, only undone: by the time this fires the page has
  // already swapped its content. So hand the URL out, then step the window back to where it
  // was. Every earlier entry was admitted by this same check, so going back cannot loop.
  // Same-document navigations never leave the origin, so this only ever acts on a
  // path-scoped app's own domain; for every other app it is a no-op.
  // did-navigate-in-page still passes positional (event, url, isMainFrame) in Electron 42,
  // unlike will-navigate/will-redirect whose first argument carries the details.
  wc.on('did-navigate-in-page', (event, url, isMainFrame) => {
    if (!isMainFrame) return;
    // Already committed and not cancellable. A missing/unparseable URL cannot be classified,
    // so fail closed by undoing it (stepBack below) rather than assuming it was fine.
    let u = null;
    if (url) { try { u = new URL(url); } catch (e) { u = null; } }
    if (!u || (u.protocol !== 'http:' && u.protocol !== 'https:')) {
      if (!u) { stepBack(wc); }
      return;
    }
    // A same-document move is the page moving itself, so it is its own requesting page: an
    // IdP page already in the window keeps its in-page routing, exactly as before.
    if (mayLoadInApp(u, wc, u)) return;
    if (opensInViewer(u)) openViewer(url, slotOf(wc));
    else {
      logExternalRoute('in-page', url);
      openInChrome(url, slotOf(wc));
    }
    stepBack(wc);
  });
}

// Scheme + host, plus the first path segment on a path-scoped app's own domain: there the
// host alone says nothing — every line reads "https://www.facebook.com" — and the path is
// what the allowlist needs tuning by. First segment only: later ones carry room, thread and
// user IDs.
function scopedDetail(u) {
  let detail = u.protocol + '//' + u.host;
  if (APP_PATH_PREFIXES.length > 0 && hasSuffix(u.hostname, [APP_DOMAIN])) {
    detail += '/' + (u.pathname.split('/')[1] || '') + (u.pathname.split('/').length > 2 ? '/…' : '');
  }
  return detail;
}

// One line whenever a URL is sent OUT to the real browser — the routing decision that has
// twice been the culprit for Messenger calls (first a messenger.com popup, then an
// about:blank one), so it names exactly what it rejected. For http(s) it logs the SCHEME +
// HOST only, never the path/query, which can carry tokens. For schemeless/internal URLs
// (about:, blob:, data:) there is no token to leak, so the whole value is logged — that is
// precisely the case where the host is empty and only the scheme tells you what happened.
function logExternalRoute(kind, url) {
  let detail = '?';
  try {
    const u = new URL(url);
    if (u.protocol === 'http:' || u.protocol === 'https:') {
      detail = scopedDetail(u);
    }
    // mailto:/tel:/file: carry an address, a number or a local path — the scheme is enough.
    else detail = IN_APP_SCHEMES.has(u.protocol) ? String(url).slice(0, 80) : u.protocol;
  } catch (e) { detail = String(url).slice(0, 40); }
  logRecovery('routed ' + kind + ' to browser: ' + detail);
}

module.exports = { attachExternalLinkRouting, openInChrome, isFirstPartyUrl, isFirstPartyHost, isAuthHost, inAppUrl };
