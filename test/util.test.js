// The two comparisons that decide what stays in an app and what is handed to the browser.
// hasSuffix is security-relevant (a lookalike domain must never pass) and pathUnder is the
// path-scoped app's boundary, so both are pinned here rather than left to inspection.
const test = require('node:test');
const assert = require('node:assert');
const { hasSuffix, pathUnder, isGoogleSignInHop, googleSurfaceAllowed, isAppUrl } = require('../lib/util');

test('hasSuffix accepts the domain and its subdomains', () => {
  assert.equal(hasSuffix('google.com', ['google.com']), true);
  assert.equal(hasSuffix('mail.google.com', ['google.com']), true);
});

test('hasSuffix rejects domains that merely contain the suffix', () => {
  assert.equal(hasSuffix('google.com.evil.com', ['google.com']), false);
  assert.equal(hasSuffix('google.evil.com', ['google.com']), false);
});

test('pathUnder matches the prefix itself and its boundary forms', () => {
  assert.equal(pathUnder('/login', ['/login']), true);
  assert.equal(pathUnder('/login/', ['/login']), true);
  assert.equal(pathUnder('/login.php', ['/login']), true);
});

test('pathUnder does not match a longer path that merely starts with the prefix', () => {
  assert.equal(pathUnder('/logins-of-x', ['/login']), false);
});

test('pathUnder matches deeper paths beneath the prefix', () => {
  assert.equal(pathUnder('/messages/t/1', ['/messages']), true);
});

test('isGoogleSignInHop admits the sign-in cookie hop on accounts.youtube.com', () => {
  assert.equal(isGoogleSignInHop(new URL('https://accounts.youtube.com/accounts/SetSID?ssdc=1&sidt=x&continue=https%3A%2F%2Fmessages.google.com%2Fweb%2F')), true);
  assert.equal(isGoogleSignInHop(new URL('https://ACCOUNTS.youtube.com/accounts/CheckConnection')), true);
});

test('isGoogleSignInHop keeps the rest of YouTube out of the app', () => {
  assert.equal(isGoogleSignInHop(new URL('https://www.youtube.com/watch?v=x')), false);
  assert.equal(isGoogleSignInHop(new URL('https://accounts.youtube.com/watch')), false);
  assert.equal(isGoogleSignInHop(new URL('https://accounts.youtube.com/accountsx')), false);
  assert.equal(isGoogleSignInHop(new URL('https://accounts.youtube.com/accounts%2f..%2fwatch')), false);
  assert.equal(isGoogleSignInHop(new URL('http://accounts.youtube.com/accounts/SetSID')), false);
  assert.equal(isGoogleSignInHop(new URL('https://accounts.youtube.com.evil.com/accounts/SetSID')), false);
});

// Messenger (www.facebook.com) is the case that matters: a sites.google.com or
// script.google.com link in a chat must go to the browser, while Google's own apps keep
// their whole product surface in-app exactly as before.
test('googleSurfaceAllowed keeps google.com content out of a non-Google app', () => {
  assert.equal(googleSurfaceAllowed('sites.google.com', 'www.facebook.com'), false);
  assert.equal(googleSurfaceAllowed('script.google.com', 'www.facebook.com'), false);
  assert.equal(googleSurfaceAllowed('mail.google.com', 'www.facebook.com'), false);
  assert.equal(googleSurfaceAllowed('google.com.evil.com', 'www.facebook.com'), false);
  assert.equal(googleSurfaceAllowed('google.com', 'app.tidal.com'), false);
});

test('googleSurfaceAllowed keeps Google\'s hosts first-party for a Google app', () => {
  assert.equal(googleSurfaceAllowed('google.com', 'mail.google.com'), true);
  assert.equal(googleSurfaceAllowed('sites.google.com', 'calendar.google.com'), true);
  assert.equal(googleSurfaceAllowed('gstatic.com', 'messages.google.com'), true);
  assert.equal(googleSurfaceAllowed('SITES.GOOGLE.COM', 'MAIL.GOOGLE.COM'), true);
});

test('googleSurfaceAllowed does not match a non-Google app that merely names one', () => {
  assert.equal(googleSurfaceAllowed('mail.google.com', 'google.com.evil.com'), false);
  assert.equal(googleSurfaceAllowed('mail.google.com', 'notgoogle.com'), false);
});

test('isAppUrl accepts same-origin app pages including multi-login and Messenger E2EE paths', () => {
  assert.equal(isAppUrl('https://mail.google.com/mail/u/0/#inbox', 'https://mail.google.com/', false), true);
  assert.equal(isAppUrl('https://tasks.google.com/u/1/tasks/', 'https://tasks.google.com/tasks/', false), true);
  assert.equal(isAppUrl('https://www.facebook.com/messages/t/12345', 'https://www.facebook.com/messages/t/', true), true);
  assert.equal(isAppUrl('https://www.facebook.com/messages/e2ee/t/12345', 'https://www.facebook.com/messages/t/', true), true);
});

test('isAppUrl rejects sign-in hosts, out-of-scope paths, and encoded path escapes', () => {
  assert.equal(isAppUrl('https://accounts.google.com/signin', 'https://mail.google.com/', false), false);
  assert.equal(isAppUrl('http://mail.google.com/', 'https://mail.google.com/', false), false);
  assert.equal(isAppUrl('https://www.facebook.com/login', 'https://www.facebook.com/messages/t/', true), false);
  assert.equal(isAppUrl('https://www.facebook.com/groups/feed', 'https://www.facebook.com/messages/t/', true), false);
  assert.equal(isAppUrl('https://www.facebook.com/messages%2f..%2fgroups', 'https://www.facebook.com/messages/t/', true), false);
});
