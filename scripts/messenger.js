/* Loaded automatically by the app whose slug is "messenger", on pages served by its own host.
 *
 * Posts desktop notifications and keeps the app-icon badge synced to newly-arrived unread
 * conversations. Facebook sends its message notifications only as web push, and Electron has
 * no push service: measured, pushManager.subscribe() rejects with "AbortError: Registration
 * failed - push service not available". Facebook does not even try in this app -- no service
 * worker, no subscribe, no permission request on a full reload -- so no setting on Facebook's
 * side can turn them on.
 *
 * The chat list ([role="grid"][aria-label="Chats"]) is the one thing that reliably updates:
 * the page keeps its own live connection and moves a conversation to the top, bolded, when
 * something new arrives. So this watches the list, syncs the unread arrival count via
 * navigator.setAppBadge() (bridged to the main process in preload.js), and posts a
 * Notification for newly arrived messages when unfocused.
 *
 * Notifications go through the page's own Notification, so preload.js's click hook raises
 * this window, and the click handler here opens the conversation it was about.
 */
(function () {
  'use strict';
  if (window.__messengerNotify) return;
  window.__messengerNotify = true;

  const ROW = 'a[href*="/messages/t/"], a[href*="/messages/e2ee/t/"]';
  // Real conversation links always carry a thread ID after /t/. Excludes the sidebar's bold
  // "Chats" heading link (<a href="/messages/t/">Chats</a>) which otherwise reads as unread.
  const THREAD_PATH = /^\/messages\/(?:e2ee\/)?t\/[^/?#]+$/i;
  // Wait this long after the chat list first renders (and document is complete) before
  // treating rows as new arrivals: Messenger's React/Relay hydration briefly toggles row
  // weights over the first ~2s of load before settling read state.
  const PRIME_MS = 3000;
  // A change is held this long before it is badged/announced, and dropped if the conversation
  // was read meanwhile -- on the phone, say. It also folds a quick run of messages into one.
  const SETTLE_MS = 3000;
  // After a banner, a conversation stays quiet this long; whatever arrives in between is
  // announced once, as its latest message, when it ends. A back-and-forth posted one banner
  // per message before this (five in one minute, in the log). Only throttles banners/sound,
  // not the app-icon badge.
  const QUIET_MS = 60000;
  // Polling cadence: fast when focused or when a message is settling, slower when unfocused
  // behind another app (document.hidden stays false on macOS/Linux when occluded), and slowest
  // when hidden/minimized. Combined with the scoped MutationObserver wakeups below, an idle
  // list does zero DOM scanning between 30s safety heartbeats while reacting in ~250ms to
  // real mutations or focus changes.
  const WAKE_MS = 250;
  const VISIBLE_MS = 2000;
  const UNFOCUSED_MS = 6000;
  const HIDDEN_MS = 12000;
  const RESCAN_MS = 30000;
  const SEEN_MAX = 200;

  const seen = new Map(); // normalized thread path -> last preview observed while unread
  const knownRead = new Set(); // normalized thread paths previously observed as read
  const chats = new Map(); // normalized thread path -> { href, pending, unannounced, since, lastAt, latest, banner }
  // Newly-arrived unread conversations currently badging the app icon. Keeping this separate
  // from banners ensures focusing Messenger to read one chat leaves remaining newly-arrived
  // unread chats badged, and messages during QUIET_MS still badge immediately after settle,
  // while pre-existing/ancient/muted unread rows never produce phantom badges on startup.
  const badgedChats = new Set();
  // readRow walks the row and reads layout/computed style. The list is ~25 rows and the page
  // mutates constantly, so a cheap DOM-only signature gates it: a row is re-read only when
  // its text, emoji alts, classes, aria-label, or unread marker changed.
  const sigs = new Map(); // path -> last cheap row signature
  const parsed = new Map(); // path -> last readRow result
  let primed = false;
  let firstRowsAt = 0;
  // Conversation paths in the last scan. A row that scrolled out of the virtualised list
  // cannot be re-armed or cleared from the DOM, so it must not keep anyPending() true.
  let rendered = new Set();

  // Track the currently-selected thread's preview so an incoming message in that thread while
  // Messenger is unfocused (behind another app) still badges and notifies even when Facebook
  // leaves the active sidebar row unbolded.
  let activePath = null;
  let activeReadPreview = null;
  let activeUnread = false;
  let activeWasBold = false;

  const normPath = (p) => String(p || '').replace(/\/+$/, '');
  const pathOf = (href) => {
    try { return normPath(new URL(href, location.href).pathname); } catch (e) { return normPath(href); }
  };

  // Visibility by rendered box size, NOT aria-hidden: measured on the live Messenger DOM,
  // Facebook wraps every group chat's visible title <span> (e.g. 146x17px) in
  // aria-hidden="true" beside a 1x1 screen-reader-only "Group chat: ..." div. Rejecting
  // aria-hidden skipped the name on every group chat. Requiring width > 1 && height > 1
  // still excludes 1x1 sr-only labels ("Active now", "Group chat: ...") and 0x0 SVG titles.
  const shown = (el) => {
    if (!el || el.closest('svg')) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 1 && rect.height > 1;
  };

  const isBold = (el) => {
    if (!el) return false;
    const fw = getComputedStyle(el).fontWeight;
    return fw === 'bold' || fw === 'bolder' || Number(fw) >= 600;
  };

  // Explicit unread markers that work even when a narrow window collapses the sidebar to
  // avatars only (text rects 0px). Deliberately narrow: never matches "Mark as unread".
  const hasUnreadMarker = (row) => {
    if (row.querySelector('[aria-label="Mark as read"]')) return true;
    const spans = row.getElementsByTagName('span');
    for (let i = 0; i < spans.length; i++) {
      const s = spans[i];
      if (s.childElementCount === 0 && /^\s*unread message\s*:/i.test(s.textContent)) return true;
    }
    return false;
  };

  // Messenger puts a relative timestamp after the preview, normally set off by an aria-hidden
  // "·". Some rows render without the separator. Recognising it by shape -- a whole token,
  // never a substring -- keeps the ticking time out of the preview without eating a message
  // that merely ends in "5m".
  const isTimestamp = (text) => {
    const t = text.trim();
    return /^\d{1,2}:\d{2}(?:\s*[AP]M)?$/i.test(t)
      || /^\d+\s*[smhdwy]$/i.test(t)
      || /^(?:just now|now|yesterday|today)$/i.test(t)
      || /^(?:monday|mon|tuesday|tues|tue|wednesday|weds|wed|thursday|thurs|thur|thu|friday|fri|saturday|sat|sunday|sun)$/i.test(t)
      || /^(?:january|jan|february|feb|march|mar|april|apr|may|june|jun|july|jul|august|aug|september|sept|sep|october|oct|november|nov|december|dec)\.?\s+\d{1,2}(?:,?\s*\d{4})?$/i.test(t);
  };

  // A genuinely new message in a never-before-seen row has a fresh timestamp ("Just now",
  // "1m".."5m"), whereas an old unread chat scrolled into a virtualised viewport carries an
  // older one ("2d", "3w", "Jan 5").
  const isFreshTimestamp = (t) => {
    const s = String(t || '').trim();
    if (!s) return true;
    return /^(?:just now|now|\d+\s*s|[1-5]\s*m)$/i.test(s);
  };

  // True when the chat list (or its scroll container) is scrolled away from the top.
  // Facebook virtualises the list, so scrolling down unmounts the real top rows and mounts
  // old conversations at DOM index 0..2 -- those must never look like top-of-inbox arrivals.
  const isListScrolled = (root) => {
    for (let el = root; el && el !== document.documentElement; el = el.parentElement) {
      if (el.scrollTop > 40) return true;
    }
    return false;
  };

  // A preview that differs only by a trailing timestamp token is the same message: the
  // relative time ticks every minute, and on a row without the "·" it can land in the preview.
  // This backstops readRow if the timestamp could not be identified there.
  const settle = (text) => {
    if (isTimestamp(text)) return '';
    const m = /^(.*\S)\s+(\S+)$/.exec(text);
    return m && isTimestamp(m[2]) ? m[1] : text;
  };
  const samePreview = (a, b) => a === b
    || (typeof a === 'string' && typeof b === 'string' && settle(a) === settle(b));

  // Status/self strings that tick or reflect our own phone activity on an unbolded active row
  // and must never trigger an active-thread false positive.
  const isIgnoredActivePreview = (text) => {
    const t = String(text || '').trim();
    if (!t) return true;
    return /^You(?::|\s+(?:sent|reacted|unsent|replied|called|missed|started|shared|named|changed|added|removed|left|pinned|set|turned))/i.test(t)
      || /^(?:Sent|Delivered|Seen|Active)\s+\d+\s*[smhdwy]\s+ago$/i.test(t)
      || /^(?:Sent|Delivered|Seen|Active now|typing\.{0,3}|.+ is typing\.{0,3})$/i.test(t);
  };

  // Parse a chat-list row into { unread, name, preview }. Walks visible text nodes and inline
  // emoji images rather than requiring childElementCount === 0, so a contact/group name or
  // preview containing an emoji <img> or nested <span> is never skipped.
  const readRow = (row) => {
    const sep = Array.from(row.querySelectorAll('[aria-hidden="true"]'))
      .find((n) => n.textContent.trim() === '·');
    const tokens = [];
    const walk = document.createTreeWalker(row, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (n.nodeType === 1) {
        if (n.tagName === 'IMG' && n.alt && shown(n)) {
          // Inline emoji images are ~16-20px; exclude large profile avatars (~48-56px).
          const rect = n.getBoundingClientRect();
          if (rect.width <= 32) {
            tokens.push({
              text: n.alt,
              el: n,
              bold: isBold(n.parentElement),
              afterSep: !!(sep && (sep.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING)),
            });
          }
        }
        continue;
      }
      const text = n.textContent.trim();
      if (!text || text === '·') continue;
      const el = n.parentElement;
      if (!el || el === row || !shown(el)) continue;
      if (sep && sep.contains(n)) continue;
      tokens.push({
        text,
        el,
        bold: isBold(el),
        afterSep: !!(sep && (sep.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING)),
      });
    }

    // Exclude everything after the "·" separator (timestamp and any trailing "· <status>"
    // metadata, measured on E2EE rows). Without a separator, drop a trailing timestamp token
    // when at least one preview token precedes it.
    let nonTime;
    let timeText = '';
    if (sep) {
      const firstAfter = tokens.find((t) => t.afterSep);
      if (firstAfter) timeText = firstAfter.text;
      nonTime = tokens.filter((t) => !t.afterSep);
    } else {
      let timeIdx = -1;
      if (tokens.length > 2) {
        for (let i = tokens.length - 1; i >= 1; i--) {
          if (isTimestamp(tokens[i].text)) { timeIdx = i; timeText = tokens[i].text; break; }
        }
      }
      nonTime = timeIdx >= 0 ? tokens.filter((t, i) => i !== timeIdx) : tokens;
    }

    const unread = nonTime.some((t) => t.bold) || hasUnreadMarker(row);
    if (nonTime.length === 0) {
      return {
        unread,
        name: (row.getAttribute('aria-label') || 'Messenger').trim() || 'Messenger',
        preview: '',
        time: timeText,
      };
    }

    // Group the first token's containing div as the name line so multi-token names (e.g.
    // "Family ❤️") stay together; fall back to the first token's element if one wrapper div
    // holds both name and preview.
    const first = nonTime[0];
    let nameContainer = first.el.closest('div');
    if (!nameContainer || !row.contains(nameContainer) || nonTime.every((t) => nameContainer.contains(t.el))) {
      nameContainer = first.el;
    }
    const nameParts = [];
    const previewParts = [];
    for (let i = 0; i < nonTime.length; i++) {
      const t = nonTime[i];
      if (i === 0 || nameContainer.contains(t.el)) nameParts.push(t.text);
      else previewParts.push(t.text);
    }
    return {
      unread,
      name: nameParts.join(' '),
      preview: previewParts.join(' '),
      time: timeText,
    };
  };

  const open = (href) => {
    const row = document.querySelector('a[href="' + CSS.escape(href) + '"]');
    // The list link drives Facebook's own router; a location change would reload the app.
    if (row) row.click();
    else location.href = href;
  };

  // Only suppress notifications for the active thread when Messenger is actually focused:
  // document.visibilityState stays "visible" on macOS/Linux when occluded behind another app,
  // so checking visibilityState swallowed replies in whichever chat the user had last open.
  const chatOpen = (path) => document.hasFocus() && normPath(location.pathname) === path;

  const chat = (path, href) => {
    if (!chats.has(path)) {
      chats.set(path, { href, pending: false, unannounced: false, since: 0, lastAt: 0, latest: null, banner: null });
    } else if (href) {
      chats.get(path).href = href;
    }
    return chats.get(path);
  };

  const closeBanner = (c) => {
    if (!c.banner) return;
    try { c.banner.close(); } catch (e) { /* already gone */ }
    c.banner = null;
  };

  const post = (path, c) => {
    closeBanner(c);
    try {
      // Do not clear c.banner on the web Notification 'close' event: macOS fires 'close'
      // when a banner auto-dismisses into Notification Center after ~5s, which prevented
      // closeBanner() from tearing down the mirrored native notification when read elsewhere.
      const n = new Notification(c.latest.name, { body: c.latest.preview.slice(0, 200), tag: path });
      n.addEventListener('click', () => open(c.href || path));
      c.banner = n;
    } catch (e) { /* a notification is a nicety; never break the page */ }
  };

  let lastBadged = -1;
  const syncAppBadge = (count) => {
    const n = Math.max(0, Math.floor(Number(count) || 0));
    if (n === lastBadged) return;
    lastBadged = n;
    try {
      if (n > 0 && typeof navigator.setAppBadge === 'function') {
        navigator.setAppBadge(n);
      } else if (n === 0 && typeof navigator.clearAppBadge === 'function') {
        navigator.clearAppBadge();
      }
    } catch (e) { /* never break the page */ }
  };

  // Cheap DOM-only signature (no layout): full text catches equal-length preview changes,
  // img[alt] catches emoji-only messages, descendant span/div classes/styles catch bold/unread
  // toggles on inner nodes, and the unread marker check catches narrow-sidebar toggles.
  const signature = (row) => {
    const imgs = row.getElementsByTagName('img');
    let alts = '';
    for (let i = 0; i < imgs.length; i++) if (imgs[i].alt) alts += imgs[i].alt;
    const spans = row.getElementsByTagName('span');
    let cls = '';
    for (let i = 0; i < spans.length; i++) {
      cls += spans[i].className + (spans[i].getAttribute('style') || '') + ';';
    }
    const divs = row.getElementsByTagName('div');
    let dcls = '';
    for (let i = 0; i < divs.length; i++) {
      dcls += divs[i].className + (divs[i].getAttribute('style') || '') + ';';
    }
    const mark = row.querySelector('[aria-label="Mark as read"]') ? '1' : '0';
    return row.textContent + '|' + alts + '|' + (row.className || '') + '|'
      + (row.getAttribute('aria-label') || '') + '|' + cls + '|' + dcls + '|' + mark;
  };

  const hasThreadRow = (el) => {
    if (!el) return false;
    const links = el.querySelectorAll(ROW);
    for (let i = 0; i < links.length; i++) {
      const href = links[i].getAttribute('href');
      if (href && THREAD_PATH.test(pathOf(href))) return true;
    }
    return false;
  };

  // Scope strictly to the Chats grid (measured: [role="navigation"] also contains the bold
  // "Chats" header link and off-grid archived/request links outside [role="grid"]).
  const threadList = () => {
    const chatsGrid = document.querySelector('[role="grid"][aria-label="Chats"]');
    if (hasThreadRow(chatsGrid)) return chatsGrid;
    const grids = document.querySelectorAll('[role="grid"]');
    for (let i = 0; i < grids.length; i++) {
      if (hasThreadRow(grids[i])) return grids[i];
    }
    const navs = document.querySelectorAll('[role="navigation"]');
    for (let i = 0; i < navs.length; i++) {
      if (hasThreadRow(navs[i])) return navs[i];
    }
    return null;
  };

  const getRows = () => {
    const root = threadList();
    if (!root) return { root: null, rows: [] };
    const raw = Array.from(root.querySelectorAll(ROW));
    const out = [];
    const seenPaths = new Set();
    for (let i = 0; i < raw.length; i++) {
      const r = raw[i];
      if (r.closest('[role="banner"]')) continue;
      const href = r.getAttribute('href');
      if (!href) continue;
      const path = pathOf(href);
      if (!THREAD_PATH.test(path) || seenPaths.has(path)) continue;
      seenPaths.add(path);
      out.push({ row: r, href, path });
    }
    return { root, rows: out };
  };

  // Scope a lightweight MutationObserver strictly to the thread-list container (never
  // document.body): its callback only marks dirty and schedules a coalesced wakeup, so an
  // idle Messenger window skips DOM scanning between heartbeats while reacting promptly.
  let dirty = true;
  let lastScanAt = 0;
  let observedContainer = null;
  let timerId = null;
  let timerDue = Infinity;

  const scheduleTick = (delay) => {
    const due = Date.now() + delay;
    if (timerId !== null && timerDue <= due) return;
    if (timerId !== null) clearTimeout(timerId);
    timerDue = due;
    timerId = setTimeout(() => {
      timerId = null;
      timerDue = Infinity;
      tick();
    }, delay);
  };

  const markDirty = () => {
    dirty = true;
    scheduleTick(WAKE_MS);
  };

  const listObserver = typeof MutationObserver === 'function'
    ? new MutationObserver(markDirty)
    : null;

  const ensureObserver = (container) => {
    if (!listObserver || !container || container === observedContainer) return;
    listObserver.disconnect();
    observedContainer = container;
    try {
      listObserver.observe(container, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['class', 'style', 'aria-label', 'alt', 'href'],
      });
    } catch (e) { observedContainer = null; }
  };

  window.addEventListener('blur', markDirty);
  window.addEventListener('focus', markDirty);
  document.addEventListener('visibilitychange', markDirty);

  const scan = () => {
    const now = Date.now();
    lastScanAt = now;
    dirty = false;
    const focused = document.hasFocus();
    const currentPath = normPath(location.pathname);
    if (currentPath !== activePath) {
      activePath = currentPath;
      activeReadPreview = null;
      activeUnread = false;
      activeWasBold = false;
    }

    const { root, rows } = getRows();
    if (root) ensureObserver(root);
    if (rows.length === 0) {
      if (/^\/(?:login|logout)\b/i.test(currentPath)) {
        badgedChats.clear();
        syncAppBadge(0);
      }
      return;
    }

    if (!primed) {
      if (document.readyState === 'complete' || !document.readyState) {
        if (!firstRowsAt) firstRowsAt = now;
      }
    }

    const present = new Set();
    const scrolled = isListScrolled(root);

    rows.forEach(({ row, href, path }, index) => {
      present.add(path);
      const sig = signature(row);
      if (sigs.get(path) !== sig) {
        sigs.set(path, sig);
        parsed.set(path, readRow(row));
      }
      const info = parsed.get(path);
      if (!info) return;

      let isUnread = info.unread;
      if (THREAD_PATH.test(currentPath) && path === currentPath) {
        if (focused) {
          activeReadPreview = info.preview;
          activeUnread = false;
          activeWasBold = false;
          // User is actively viewing this thread right now: treat as read immediately so the
          // badge clears on focus without waiting for Facebook's network read-receipt round-trip.
          isUnread = false;
        } else if (!info.unread) {
          if (activeWasBold && samePreview(seen.get(path), info.preview)) {
            // Facebook had bolded this thread and just unbolded it without a new preview
            // (e.g. read on another device) -- treat it as read and update the baseline.
            activeWasBold = false;
            activeUnread = false;
            activeReadPreview = info.preview;
          } else if (!primed || activeReadPreview === null) {
            activeReadPreview = info.preview;
          } else if (samePreview(activeReadPreview, info.preview)) {
            activeUnread = false;
          } else if (isIgnoredActivePreview(info.preview)) {
            // Outgoing phone reply or ticking status ("Sent 2m ago"): update baseline if self.
            if (/^You(?::|\s)/i.test(String(info.preview || '').trim())) {
              activeReadPreview = info.preview;
              activeUnread = false;
            }
          } else {
            activeUnread = true;
          }
          if (activeUnread) isUnread = true;
        } else {
          activeWasBold = true;
          activeUnread = true;
        }
      }

      if (!isUnread) {
        // Read -- here or on another device. Remember it was read so a future arrival at any
        // list index (e.g. below pinned chats) is recognised as new, tear down any banner,
        // and drop this thread from the active badge count.
        knownRead.add(path);
        seen.delete(path);
        badgedChats.delete(path);
        if (chats.has(path)) { closeBanner(chats.get(path)); chats.delete(path); }
        return;
      }

      const wasRead = knownRead.delete(path);
      const known = seen.has(path);
      if (!samePreview(seen.get(path), info.preview)) {
        seen.set(path, info.preview);
        // Before primed finishes, only learn pre-existing unread rows so startup hydration and
        // old unread threads never trigger phantom badges or sounds. Once primed, a
        // previously-read row turning unread counts at any index (even below pinned chats); an
        // unseen row counts only at the top of an unscrolled list with a fresh timestamp so
        // scrolling a virtualised list into old unread chats never triggers phantom alerts.
        const isTopFreshArrival = !scrolled && index <= 2 && isFreshTimestamp(info.time);
        if (primed && (known || wasRead || isTopFreshArrival)) {
          const c = chat(path, href);
          if (!c.pending) { c.pending = true; c.since = now; }
          c.latest = info;
        }
      }
    });

    rendered = present;

    // The list virtualises rows that scroll out; their parsed state would only grow. `seen`
    // and `knownRead` stay bounded so returning rows aren't mistaken for new arrivals.
    for (const path of sigs.keys()) if (!present.has(path)) sigs.delete(path);
    for (const path of parsed.keys()) if (!present.has(path)) parsed.delete(path);
    if (seen.size > SEEN_MAX) {
      for (const path of seen.keys()) {
        if (seen.size <= SEEN_MAX) break;
        if (!present.has(path) && !chats.has(path)) seen.delete(path);
      }
    }
    if (knownRead.size > SEEN_MAX) {
      for (const path of knownRead) {
        if (knownRead.size <= SEEN_MAX) break;
        if (!present.has(path)) knownRead.delete(path);
      }
    }

    chats.forEach((c, path) => {
      if (chatOpen(path)) {
        c.pending = false;
        c.unannounced = false;
        badgedChats.delete(path);
        return;
      }
      if (focused) {
        // The app is focused but this conversation is not open. A banner would interrupt
        // someone already in the list, so hold it back -- but remember it was never
        // announced: if the window loses focus while the chat is still unread, it still
        // needs to be announced (and the seen preview will not change again to re-arm it).
        if (c.pending) { c.pending = false; c.unannounced = true; }
        return;
      }
      if (c.unannounced && present.has(path) && seen.has(path)) {
        c.unannounced = false;
        c.pending = true;
        c.since = now;
      }
      if (!c.pending) return;
      if (now - c.since < SETTLE_MS) return;
      // Badge as soon as SETTLE_MS elapses even if the banner is still inside QUIET_MS.
      badgedChats.add(path);
      if (now - c.lastAt < QUIET_MS) return;
      c.pending = false;
      c.lastAt = now;
      post(path, c);
    });

    syncAppBadge(badgedChats.size);

    // Wait for document load + PRIME_MS settle before arming so React hydration and style
    // loading never emit false badges or notifications on startup/reload.
    if (!primed && firstRowsAt && now - firstRowsAt >= PRIME_MS) {
      primed = true;
    }
  };

  const anyPending = () => {
    if (!primed) return true;
    let pending = false;
    chats.forEach((c, path) => {
      // Only count an unannounced chat while its row can still convert it to pending (the
      // same condition the scan loop uses); otherwise a chat whose row scrolled out would
      // hold the fast cadence forever, even hidden.
      if (c.pending || (c.unannounced && rendered.has(path) && seen.has(path))) pending = true;
    });
    return pending;
  };

  const tick = () => {
    const now = Date.now();
    const containerAlive = observedContainer && observedContainer.isConnected;
    if (dirty || anyPending() || !containerAlive || now - lastScanAt >= RESCAN_MS) {
      scan();
    }
    const nextDelay = anyPending() || dirty
      ? VISIBLE_MS
      : document.hidden
        ? HIDDEN_MS
        : document.hasFocus()
          ? VISIBLE_MS
          : UNFOCUSED_MS;
    scheduleTick(nextDelay);
  };
  scheduleTick(VISIBLE_MS);
})();
