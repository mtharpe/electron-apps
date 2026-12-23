const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const MESSENGER_SRC = fs.readFileSync(
  path.join(__dirname, '..', 'scripts', 'messenger.js'),
  'utf8',
);

// Minimal DOM + timer harness to run scripts/messenger.js verbatim under node:test.
class NodeStub {
  constructor(nodeType) {
    this.nodeType = nodeType;
    this.parentElement = null;
    this.children = [];
    this.childNodes = [];
  }
  contains(other) {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }
  compareDocumentPosition(other) {
    let root = this;
    while (root.parentElement) root = root.parentElement;
    const order = [];
    const walk = (n) => {
      order.push(n);
      for (const c of n.childNodes) walk(c);
    };
    walk(root);
    const a = order.indexOf(this);
    const b = order.indexOf(other);
    if (a < 0 || b < 0) return 0;
    return a < b ? 4 : a > b ? 2 : 0; // DOCUMENT_POSITION_FOLLOWING = 4
  }
}

class TextStub extends NodeStub {
  constructor(text) {
    super(3);
    this.textContent = text;
  }
}

class ElementStub extends NodeStub {
  constructor(tagName, opts = {}) {
    super(1);
    this.tagName = tagName.toUpperCase();
    this.attrs = Object.assign({}, opts.attrs);
    this.className = opts.className || '';
    this.alt = opts.alt || '';
    this.fontWeight = opts.fontWeight || '400';
    this.rect = opts.rect || { width: 100, height: 18 };
    this.scrollTop = opts.scrollTop || 0;
    this.isConnected = true;
    this.clicked = 0;
    if (opts.text) this.appendChild(new TextStub(opts.text));
    if (opts.children) {
      for (const c of opts.children) this.appendChild(c);
    }
  }
  get childElementCount() { return this.children.length; }
  get textContent() {
    return this.childNodes.map((c) => c.textContent).join('');
  }
  appendChild(child) {
    child.parentElement = this;
    this.childNodes.push(child);
    if (child.nodeType === 1) this.children.push(child);
    return child;
  }
  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
  }
  setAttribute(name, val) {
    this.attrs[name] = String(val);
  }
  getBoundingClientRect() { return this.rect; }
  click() { this.clicked++; }
  matches(sel) {
    return sel.split(',').some((part) => {
      const s = part.trim();
      if (s === 'span' || s === 'div' || s === 'svg') return this.tagName === s.toUpperCase();
      if (s === '[role="navigation"]') return this.getAttribute('role') === 'navigation';
      if (s === '[role="grid"]') return this.getAttribute('role') === 'grid';
      if (s === '[role="grid"][aria-label="Chats"]') {
        return this.getAttribute('role') === 'grid' && this.getAttribute('aria-label') === 'Chats';
      }
      if (s === '[role="banner"]') return this.getAttribute('role') === 'banner';
      if (s === '[aria-hidden="true"]') return this.getAttribute('aria-hidden') === 'true';
      if (s === '[aria-label="Mark as read"]') return this.getAttribute('aria-label') === 'Mark as read';
      if (s === 'a[href*="/messages/t/"]') return this.tagName === 'A' && (this.getAttribute('href') || '').includes('/messages/t/');
      if (s === 'a[href*="/messages/e2ee/t/"]') return this.tagName === 'A' && (this.getAttribute('href') || '').includes('/messages/e2ee/t/');
      const hrefEq = /^a\[href="(.+)"\]$/.exec(s);
      if (hrefEq) return this.tagName === 'A' && this.getAttribute('href') === hrefEq[1];
      return false;
    });
  }
  closest(sel) {
    let cur = this;
    while (cur) {
      if (cur.nodeType === 1 && cur.matches(sel)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = (el) => {
      for (const c of el.children) {
        if (c.matches(sel)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  getElementsByTagName(tag) {
    const t = tag.toUpperCase();
    const out = [];
    const walk = (el) => {
      for (const c of el.children) {
        if (c.tagName === t) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
}

function makeRow({
  href, name, nameEmoji, preview, previewEmoji, time = '1m', extraAfterTime = null,
  unread = false, groupChat = false, narrow = false, ariaLabel, srUnread = false,
  markAsRead = false, markAsUnread = false,
}) {
  const fw = unread ? '600' : '400';
  const nameFw = unread ? '600' : '500';
  const textRect = narrow ? { width: 0, height: 0 } : { width: 100, height: 18 };
  // Mirror Facebook's real group-chat DOM: 1x1 sr-only "Group chat: ..." div + aria-hidden="true"
  // on the visible name <span>.
  const nameSpan = new ElementStub('span', {
    fontWeight: nameFw,
    rect: textRect,
    className: unread ? 'b' : 'r',
    attrs: groupChat ? { 'aria-hidden': 'true' } : {},
  });
  if (name) nameSpan.appendChild(new TextStub(name));
  if (nameEmoji) {
    nameSpan.appendChild(new ElementStub('img', { alt: nameEmoji, rect: narrow ? { width: 0, height: 0 } : { width: 16, height: 16 } }));
  }
  const previewSpan = new ElementStub('span', { fontWeight: fw, rect: textRect, className: unread ? 'pb' : 'pr' });
  if (preview) previewSpan.appendChild(new TextStub(preview));
  if (previewEmoji) {
    previewSpan.appendChild(new ElementStub('img', { alt: previewEmoji, rect: narrow ? { width: 0, height: 0 } : { width: 16, height: 16 } }));
  }
  const previewLine = new ElementStub('div', { children: [previewSpan] });
  if (time) {
    previewLine.appendChild(new ElementStub('span', { attrs: { 'aria-hidden': 'true' }, text: '·', rect: { width: 6, height: 18 } }));
    previewLine.appendChild(new ElementStub('span', { text: time, rect: textRect }));
  }
  if (extraAfterTime) {
    previewLine.appendChild(new ElementStub('span', { attrs: { 'aria-hidden': 'true' }, text: '·', rect: { width: 4, height: 14 } }));
    previewLine.appendChild(new ElementStub('span', { text: extraAfterTime, rect: { width: 38, height: 15 } }));
  }
  const children = [];
  if (groupChat) {
    children.push(new ElementStub('div', { text: 'Active now', rect: { width: 1, height: 1 } }));
    children.push(new ElementStub('div', { text: 'Group chat: ' + (name || ''), rect: { width: 1, height: 1 } }));
  }
  children.push(new ElementStub('div', { children: [nameSpan] }));
  children.push(previewLine);
  if (srUnread) {
    children.push(new ElementStub('span', { text: 'Unread message:', rect: { width: 1, height: 1 } }));
  }
  if (markAsRead) {
    children.push(new ElementStub('div', { attrs: { 'aria-label': 'Mark as read' }, rect: { width: 12, height: 12 } }));
  }
  if (markAsUnread) {
    children.push(new ElementStub('div', { attrs: { 'aria-label': 'Mark as unread' }, rect: { width: 12, height: 12 } }));
  }
  const attrs = { href };
  if (ariaLabel) attrs['aria-label'] = ariaLabel;
  return new ElementStub('a', { attrs, children });
}

function createHarness(opts = {}) {
  let now = 1_000_000;
  let nextId = 1;
  const timers = new Map();
  let focused = !!opts.focused;
  let hidden = !!opts.hidden;
  let pathname = opts.pathname || '/messages/t/active/';
  const badgeCalls = [];
  const notifications = [];
  const observers = [];
  const winListeners = {};
  const docListeners = {};

  const root = new ElementStub('div');
  const nav = new ElementStub('div', { attrs: { role: 'navigation', 'aria-label': 'Thread list' } });
  // Reproduce Facebook's real sidebar structure: bold "Chats" heading link + off-grid drawer
  // links sitting inside [role="navigation"] outside [role="grid"][aria-label="Chats"].
  const chatsHeading = new ElementStub('a', {
    attrs: { href: '/messages/t/' },
    text: 'Chats',
    fontWeight: '700',
    rect: { width: 66, height: 28 },
  });
  const grid = new ElementStub('div', { attrs: { role: 'grid', 'aria-label': 'Chats' } });
  const offGrid = new ElementStub('div');
  offGrid.appendChild(makeRow({ href: '/messages/e2ee/t/offgrid99/', name: 'Hidden Request', preview: 'Old spam', unread: true }));
  nav.appendChild(chatsHeading);
  nav.appendChild(grid);
  nav.appendChild(offGrid);
  root.appendChild(nav);

  const setRows = (rows) => {
    grid.children = [];
    grid.childNodes = [];
    for (const r of rows) grid.appendChild(r);
  };
  const notifyMutation = () => {
    for (const o of observers) o.cb();
  };

  class FakeNotification {
    constructor(title, options = {}) {
      this.title = title;
      this.body = options.body || '';
      this.tag = options.tag || '';
      this.closed = false;
      this.listeners = {};
      notifications.push(this);
    }
    addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); }
    emit(ev) { for (const fn of (this.listeners[ev] || [])) fn(); }
    close() { this.closed = true; }
  }

  class FakeMutationObserver {
    constructor(cb) { this.cb = cb; this.target = null; observers.push(this); }
    observe(target) { this.target = target; }
    disconnect() { this.target = null; }
  }

  const fakeDate = function () { return new Date(now); };
  fakeDate.now = () => now;

  const setTimeoutFn = (fn, ms) => {
    const id = nextId++;
    timers.set(id, { due: now + Math.max(0, ms || 0), fn });
    return id;
  };
  const clearTimeoutFn = (id) => { timers.delete(id); };

  const advance = (ms) => {
    const target = now + ms;
    while (true) {
      let bestId = null;
      let bestDue = Infinity;
      for (const [id, t] of timers) {
        if (t.due <= target && t.due < bestDue) { bestDue = t.due; bestId = id; }
      }
      if (bestId === null) break;
      const t = timers.get(bestId);
      timers.delete(bestId);
      now = t.due;
      t.fn();
    }
    now = target;
  };

  const sandbox = {
    Date: fakeDate,
    setTimeout: setTimeoutFn,
    clearTimeout: clearTimeoutFn,
    URL,
    CSS: { escape: (s) => s },
    Node: { DOCUMENT_POSITION_FOLLOWING: 4 },
    NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 },
    Notification: FakeNotification,
    MutationObserver: FakeMutationObserver,
    getComputedStyle: (el) => ({ fontWeight: (el && el.fontWeight) || '400' }),
    navigator: {
      setAppBadge: (n) => { badgeCalls.push(n); return Promise.resolve(); },
      clearAppBadge: () => { badgeCalls.push(0); return Promise.resolve(); },
    },
    location: {
      get href() { return 'https://www.facebook.com' + pathname; },
      get pathname() { return pathname; },
    },
    window: {
      addEventListener: (ev, fn) => { (winListeners[ev] = winListeners[ev] || []).push(fn); },
    },
    document: {
      readyState: 'complete',
      get hidden() { return hidden; },
      get visibilityState() { return hidden ? 'hidden' : 'visible'; },
      hasFocus: () => focused,
      addEventListener: (ev, fn) => { (docListeners[ev] = docListeners[ev] || []).push(fn); },
      querySelectorAll: (sel) => root.querySelectorAll(sel),
      querySelector: (sel) => root.querySelector(sel),
      createTreeWalker: (start, mask) => {
        const list = [];
        const walk = (n) => {
          for (const c of n.childNodes) {
            if ((c.nodeType === 1 && (mask & 1)) || (c.nodeType === 3 && (mask & 4))) list.push(c);
            if (c.nodeType === 1) walk(c);
          }
        };
        walk(start);
        let idx = 0;
        return { nextNode: () => (idx < list.length ? list[idx++] : null) };
      },
    },
  };
  sandbox.window.Notification = FakeNotification;
  sandbox.window.location = sandbox.location;

  return {
    setRows,
    notifyMutation,
    advance,
    badgeCalls,
    notifications,
    setFocused: (v) => {
      focused = v;
      for (const fn of (winListeners[v ? 'focus' : 'blur'] || [])) fn();
    },
    setHidden: (v) => {
      hidden = v;
      for (const fn of (docListeners.visibilitychange || [])) fn();
    },
    setPath: (p) => { pathname = p; },
    setScrollTop: (y) => { grid.scrollTop = y; },
    start: () => vm.runInNewContext(MESSENGER_SRC, sandbox),
  };
}

test('ignores bold Chats heading, off-grid unread links, and pre-existing startup unread rows', () => {
  const h = createHarness({ focused: false, pathname: '/messages/t/' });
  h.setRows([
    makeRow({ href: '/messages/t/101/', name: 'Old Unread', preview: 'From last month', unread: true }),
    makeRow({ href: '/messages/t/102/', name: 'Read Chat', preview: 'All caught up', unread: false }),
  ]);
  h.start();
  h.advance(10000);

  assert.deepEqual(h.badgeCalls, [0]);
  assert.equal(h.notifications.length, 0);
});

test('detects group chats whose visible title span has aria-hidden="true"', () => {
  const h = createHarness({ focused: false, pathname: '/messages/t/0/' });
  h.setRows([
    makeRow({ href: '/messages/t/group1/', name: 'Weekend Crew', preview: 'Alice: old', unread: false, groupChat: true }),
  ]);
  h.start();
  h.advance(6000); // finish PRIME_MS
  assert.deepEqual(h.badgeCalls, [0]);

  // First message arrives in the group chat.
  h.setRows([
    makeRow({ href: '/messages/t/group1/', name: 'Weekend Crew', preview: 'Bob: dinner at 7?', unread: true, groupChat: true }),
  ]);
  h.notifyMutation();
  h.advance(4500);
  assert.deepEqual(h.badgeCalls, [0, 1]);
  assert.equal(h.notifications.length, 1);
  assert.equal(h.notifications[0].title, 'Weekend Crew');
  assert.equal(h.notifications[0].body, 'Bob: dinner at 7?');

  // Second message after QUIET_MS also has a distinct preview (not "" == "").
  h.advance(61000);
  h.setRows([
    makeRow({ href: '/messages/t/group1/', name: 'Weekend Crew', preview: 'Carol: count me in', unread: true, groupChat: true }),
  ]);
  h.notifyMutation();
  h.advance(4500);
  assert.equal(h.notifications.length, 2);
  assert.equal(h.notifications[1].title, 'Weekend Crew');
  assert.equal(h.notifications[1].body, 'Carol: count me in');
});

test('detects replies in the currently open thread while unfocused behind another app and ignores ticking status', () => {
  const h = createHarness({ focused: true, pathname: '/messages/t/alice/' });
  h.setRows([
    makeRow({ href: '/messages/t/alice/', name: 'Alice', preview: 'See you soon', unread: false, extraAfterTime: 'Muted' }),
  ]);
  h.start();
  h.advance(6000); // finish PRIME_MS
  assert.deepEqual(h.badgeCalls, [0]);

  // Switch to another app: window stays visible (macOS occlusion behavior) but unfocused.
  h.setFocused(false);
  h.advance(300);

  // Ticking relative status ("Sent 2m ago") must NOT trigger a false badge or notification.
  h.setRows([
    makeRow({ href: '/messages/t/alice/', name: 'Alice', preview: 'Sent 2m ago', unread: false }),
  ]);
  h.notifyMutation();
  h.advance(5000);
  assert.deepEqual(h.badgeCalls, [0]);
  assert.equal(h.notifications.length, 0);

  // Alice replies while her thread is still open, and Facebook leaves the active row unbolded.
  h.setRows([
    makeRow({ href: '/messages/t/alice/', name: 'Alice', preview: 'Are you free now?', unread: false }),
  ]);
  h.notifyMutation();
  h.advance(4500);
  assert.deepEqual(h.badgeCalls, [0, 1]);
  assert.equal(h.notifications.length, 1);
  assert.equal(h.notifications[0].title, 'Alice');
  assert.equal(h.notifications[0].body, 'Are you free now?');

  // Focusing Messenger clears the active thread's badge immediately.
  h.setFocused(true);
  h.advance(300);
  assert.deepEqual(h.badgeCalls, [0, 1, 0]);
});

test('ignores outgoing phone replies in the open unfocused thread and clears when unbolded remotely', () => {
  const h = createHarness({ focused: true, pathname: '/messages/t/alice/' });
  h.setRows([
    makeRow({ href: '/messages/t/alice/', name: 'Alice', preview: 'Hey', unread: false }),
  ]);
  h.start();
  h.advance(6000);

  h.setFocused(false);
  h.advance(300);

  // User replies from phone -> preview starts with "You:" -> must not badge or notify.
  h.setRows([
    makeRow({ href: '/messages/t/alice/', name: 'Alice', preview: 'You: On my way', unread: false }),
  ]);
  h.notifyMutation();
  h.advance(5000);
  assert.deepEqual(h.badgeCalls, [0]);
  assert.equal(h.notifications.length, 0);

  // Now Alice replies AND Facebook bolds the active row; then user reads it on phone (unbolds).
  h.setRows([
    makeRow({ href: '/messages/t/alice/', name: 'Alice', preview: 'Cool see ya', unread: true }),
  ]);
  h.notifyMutation();
  h.advance(4500);
  assert.deepEqual(h.badgeCalls, [0, 1]);

  h.setRows([
    makeRow({ href: '/messages/t/alice/', name: 'Alice', preview: 'Cool see ya', unread: false }),
  ]);
  h.notifyMutation();
  h.advance(300);
  assert.deepEqual(h.badgeCalls, [0, 1, 0]);
});

test('detects unread rows with emojis in contact name or preview, and below pinned chats (index >= 3)', () => {
  const h = createHarness({ focused: false, pathname: '/messages/t/0/' });
  h.setRows([
    makeRow({ href: '/messages/t/pin1/', name: 'Pinned 1', preview: 'old', unread: false }),
    makeRow({ href: '/messages/t/pin2/', name: 'Pinned 2', preview: 'old', unread: false }),
    makeRow({ href: '/messages/t/pin3/', name: 'Pinned 3', preview: 'old', unread: false }),
    makeRow({ href: '/messages/t/fam/', name: 'Family', nameEmoji: '❤️', preview: 'old', unread: false }),
  ]);
  h.start();
  h.advance(6000);
  assert.deepEqual(h.badgeCalls, [0]);

  // Previously-read row at index 3 (below 3 pinned chats) turns unread with emoji in name + emoji-only preview.
  h.setRows([
    makeRow({ href: '/messages/t/pin1/', name: 'Pinned 1', preview: 'old', unread: false }),
    makeRow({ href: '/messages/t/pin2/', name: 'Pinned 2', preview: 'old', unread: false }),
    makeRow({ href: '/messages/t/pin3/', name: 'Pinned 3', preview: 'old', unread: false }),
    makeRow({ href: '/messages/t/fam/', name: 'Family', nameEmoji: '❤️', preview: '', previewEmoji: '👍', unread: true }),
  ]);
  h.notifyMutation();
  h.advance(4500);
  assert.deepEqual(h.badgeCalls, [0, 1]);
  assert.equal(h.notifications.length, 1);
  assert.equal(h.notifications[0].title, 'Family ❤️');
  assert.equal(h.notifications[0].body, '👍');
});

test('detects unread markers in narrow collapsed sidebar without false-positiving on Mark as unread', () => {
  const h = createHarness({ focused: false, pathname: '/messages/t/0/' });
  h.setRows([
    makeRow({ href: '/messages/t/1/', name: 'Read Chat', preview: 'ok', unread: false, narrow: true, markAsUnread: true }),
    makeRow({ href: '/messages/t/2/', name: 'Chat Two', preview: 'ok', unread: false, narrow: true }),
  ]);
  h.start();
  h.advance(6000);
  assert.deepEqual(h.badgeCalls, [0]);

  h.setRows([
    makeRow({ href: '/messages/t/1/', name: 'Read Chat', preview: 'ok', unread: false, narrow: true, markAsUnread: true }),
    makeRow({ href: '/messages/t/2/', name: 'Chat Two', preview: 'hi', unread: true, narrow: true, srUnread: true, ariaLabel: 'Chat Two' }),
  ]);
  h.notifyMutation();
  h.advance(4500);
  assert.deepEqual(h.badgeCalls, [0, 1]);
});

test('keeps remaining unread count when focusing one chat and closes banner even after OS auto-dismiss', () => {
  const h = createHarness({ focused: false, pathname: '/messages/t/0/' });
  h.setRows([
    makeRow({ href: '/messages/t/1/', name: 'Alice', preview: 'hi', unread: false }),
    makeRow({ href: '/messages/t/2/', name: 'Bob', preview: 'yo', unread: false }),
  ]);
  h.start();
  h.advance(6000);

  h.setRows([
    makeRow({ href: '/messages/t/1/', name: 'Alice', preview: 'new 1', unread: true }),
    makeRow({ href: '/messages/t/2/', name: 'Bob', preview: 'new 2', unread: true }),
  ]);
  h.notifyMutation();
  h.advance(4500);
  assert.deepEqual(h.badgeCalls, [0, 2]);
  assert.equal(h.notifications.length, 2);

  // Simulate macOS auto-dismissing the banner into Notification Center.
  h.notifications[0].emit('close');

  // User focuses Messenger on Alice's thread (leaving Bob unread): badge drops 2 -> 1, not 0.
  h.setPath('/messages/t/1/');
  h.setFocused(true);
  h.advance(300);
  assert.deepEqual(h.badgeCalls, [0, 2, 1]);
  assert.equal(h.notifications[0].closed, true);

  // User reads Bob on another device while unfocused: badge drops 1 -> 0 and Bob's banner closes.
  h.setFocused(false);
  h.setRows([
    makeRow({ href: '/messages/t/1/', name: 'Alice', preview: 'new 1', unread: false }),
    makeRow({ href: '/messages/t/2/', name: 'Bob', preview: 'new 2', unread: false }),
  ]);
  h.notifyMutation();
  h.advance(300);
  assert.deepEqual(h.badgeCalls, [0, 2, 1, 0]);
  assert.equal(h.notifications[1].closed, true);
});

test('scrolling a virtualized list into old unread chats never triggers badges or notifications', () => {
  const h = createHarness({ focused: false, pathname: '/messages/t/0/' });
  h.setRows([
    makeRow({ href: '/messages/t/top1/', name: 'Top 1', preview: 'recent', time: '5m', unread: false }),
    makeRow({ href: '/messages/t/top2/', name: 'Top 2', preview: 'recent', time: '10m', unread: false }),
  ]);
  h.start();
  h.advance(6000);
  assert.deepEqual(h.badgeCalls, [0]);

  // Simulate virtualized scroll down: top rows unmount and old unread rows mount at DOM index 0..1.
  h.setScrollTop(1200);
  h.setRows([
    makeRow({ href: '/messages/t/old1/', name: 'Old 1', preview: 'months ago', time: '3w', unread: true }),
    makeRow({ href: '/messages/t/old2/', name: 'Old 2', preview: 'even older', time: '1m', unread: true }),
  ]);
  h.notifyMutation();
  h.advance(5000);
  assert.deepEqual(h.badgeCalls, [0]);
  assert.equal(h.notifications.length, 0);

  // Even at scrollTop 0, an unseen row with a stale timestamp ("3w") does not fire.
  h.setScrollTop(0);
  h.setRows([
    makeRow({ href: '/messages/t/old3/', name: 'Old 3', preview: 'stale', time: '3w', unread: true }),
  ]);
  h.notifyMutation();
  h.advance(5000);
  assert.deepEqual(h.badgeCalls, [0]);
  assert.equal(h.notifications.length, 0);
});
