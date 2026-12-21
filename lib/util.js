// Helpers with no dependencies of their own, used across most of the other modules.
// Kept together here rather than duplicated: hasSuffix in particular is a security-relevant
// comparison (see below) and must behave identically everywhere it is asked.

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Logged, not silent. The failure this exists for is invisible from inside the app -- a
// window holding a dead connection looks identical to an idle one -- so the journal is the
// only place the behaviour can be confirmed after the fact. `journalctl --user -t <slug>`,
// or grep the launcher's output for "[recovery]".
function logRecovery(msg) {
  try { console.log('[recovery] ' + msg); } catch (e) { /* never worth taking the app down */ }
}

// The try/catch above cannot see a failed write: Node reports it later, as an 'error' event
// on the stream, and an unhandled one is an uncaught exception — Electron's "A JavaScript
// error occurred in the main process" dialog. That happens whenever stdout outlives whatever
// it was attached to: measured, an app launched from a terminal that then went away hit
// EIO on its next log line, mid-sign-in. Losing a log line is fine; losing the app is not.
for (const stream of [process.stdout, process.stderr]) {
  try { if (stream) stream.on('error', () => { /* see above */ }); } catch (e) { /* ignore */ }
}

// True if `host` equals or is a subdomain of any suffix in the list. Suffix-matched rather
// than regex'd, so lookalikes like "google.com.evil.com" / "google.evil.com" don't match.
function hasSuffix(host, suffixes) {
  host = String(host || '').toLowerCase();
  return suffixes.some((s) => host === s || host.endsWith('.' + s));
}

// True if `pathname` sits under one of `prefixes`. Boundary-aware: `/login` matches
// `/login`, `/login/`, `/login.php` but NOT `/logins-of-x`. `/` as a prefix would otherwise
// match every path — kept exact-only. (`?` is not a boundary: a URL's pathname never contains
// one; the query is a separate component.)
function pathUnder(pathname, prefixes) {
  const p = (pathname || '/').toLowerCase();
  for (const prefix of prefixes) {
    if (p === prefix) return true;
    if (prefix === '/') continue;
    if (p.startsWith(prefix + '/') || p.startsWith(prefix + '.')) return true;
  }
  return false;
}

// A comma/whitespace-separated list of hostnames or path prefixes, as stored in
// services.conf's optional fields (and app-config.json). One parser for both so the list
// forms cannot drift apart: trim, lowercase, drop a leading dot (".example.com" is meant as
// a suffix just like "example.com"), drop empty entries.
function parseHostList(value) {
  return String(value || '')
    .split(/[,\s]+/)
    .map((s) => s.trim().toLowerCase().replace(/^\.+/, ''))
    .filter(Boolean);
}

// Google's sign-in finishes by bouncing through accounts.youtube.com/accounts/SetSID (and
// sometimes other /accounts/ endpoints there) to set the session cookies on youtube.com, then
// redirects back to the `continue` URL. It is a hop in Google's own login chain, not
// content: sent to the browser, the app's sign-in stops half done and the first pairing
// opens in Chrome. Only the exact host and its /accounts/ path are admitted -- the rest of
// youtube.com is ordinary outside content and still goes to the browser.
function isGoogleSignInHop(u) {
  if (!u || u.protocol !== 'https:') return false;
  if (String(u.hostname || '').toLowerCase() !== 'accounts.youtube.com') return false;
  if (/%2f|%5c|%00/i.test(u.pathname)) return false;
  return pathUnder(u.pathname, ['/accounts']);
}

// Whether `host` is Google's own product surface FOR THIS APP. Google's hosts count as
// first-party only when the app itself lives on google.com: for any other app they are
// somebody else's site, and under google.com sit hosts that serve anyone's content
// (sites.google.com, script.google.com), so a link in a chat would otherwise replace the
// app's window with that page. A non-Google app still meets Google at its sign-in pages,
// which routing admits separately (isSignInPage) -- accounts.google.com and www.google.com's
// Workspace SSO paths, not content.
function googleSurfaceAllowed(host, appHost) {
  return hasSuffix(host, ['google.com', 'gstatic.com'])
    && hasSuffix(appHost, ['google.com']);
}

// Whether `href` is a page belonging to the app itself (not a sign-in host, marketing page,
// or an out-of-scope section of a host the app only tenants). Used for zoom restoration,
// zoom capture, and idle reloads so Messenger E2EE threads (/messages/e2ee/t/...) and
// multi-login paths (/u/1/tasks/) still count as the app while sign-in pages do not.
function isAppUrl(href, appUrl, pathScoped) {
  let u, app;
  try {
    u = new URL(href);
    app = new URL(appUrl);
  } catch (e) {
    return false;
  }
  if (u.protocol !== app.protocol || u.origin !== app.origin) return false;
  if (!pathScoped) return true;
  if (/%2f|%5c|%00/i.test(u.pathname)) return false;
  const first = '/' + (app.pathname.split('/')[1] || '');
  return first === '/' ? true : pathUnder(u.pathname, [first]);
}

module.exports = {
  wait, logRecovery, hasSuffix, pathUnder, parseHostList, isGoogleSignInHop,
  googleSurfaceAllowed, isAppUrl,
};
