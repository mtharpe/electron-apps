// App-icon badge count driven by unread notifications across open windows.
// Kept free of Electron imports (like lib/idle-reload.js) so the state machine
// (unfocused increment, tag deduplication, programmatic dismiss, focus/close clear)
// is directly unit-testable and adds no module-graph dependencies.

const MAX_KEYS_PER_WINDOW = 100;

function createBadgeTracker(opts) {
  const applyCount = (opts && opts.setBadgeCount) || (() => {});
  // win -> Set<string> of unread notification keys
  const unread = new Map();
  let lastApplied = 0;

  function sync() {
    let total = 0;
    for (const [win, keys] of unread) {
      if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) {
        unread.delete(win);
        continue;
      }
      total += keys.size;
    }
    if (total === lastApplied) return total;
    lastApplied = total;
    try { applyCount(total); } catch (e) { /* never fatal */ }
    return total;
  }

  // Record an unread notification for `win` under `key`. Ignored while the user is
  // actively focused on that window; a background account window in a multi-account app
  // still badges the app until that window is focused.
  function note(win, key) {
    if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) return sync();
    if (typeof win.isFocused === 'function' && win.isFocused()) return sync();
    let keys = unread.get(win);
    if (!keys) {
      keys = new Set();
      unread.set(win, keys);
    }
    const k = String(key || '');
    if (!k) return sync();
    keys.add(k);
    while (keys.size > MAX_KEYS_PER_WINDOW) {
      const oldest = keys.values().next().value;
      if (oldest === undefined) break;
      keys.delete(oldest);
    }
    return sync();
  }

  // Remove a single notification key (e.g. Messenger closing a banner because the chat
  // was read on another device).
  function dismiss(win, key) {
    const keys = unread.get(win);
    if (!keys) return sync();
    keys.delete(String(key || ''));
    if (keys.size === 0) unread.delete(win);
    return sync();
  }

  function clearWindow(win) {
    if (!unread.has(win)) return sync();
    unread.delete(win);
    return sync();
  }

  function count() {
    let total = 0;
    for (const [win, keys] of unread) {
      if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) continue;
      total += keys.size;
    }
    return total;
  }

  return { note, dismiss, clearWindow, count };
}

module.exports = { createBadgeTracker };
