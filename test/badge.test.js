const test = require('node:test');
const assert = require('node:assert');
const { createBadgeTracker } = require('../lib/badge');

function fakeWin(opts = {}) {
  const state = {
    focused: !!opts.focused,
    destroyed: !!opts.destroyed,
  };
  return {
    state,
    isFocused: () => state.focused,
    isDestroyed: () => state.destroyed,
  };
}

test('badges on unfocused notifications and deduplicates by key/tag', () => {
  const applied = [];
  const badge = createBadgeTracker({ setBadgeCount: (n) => applied.push(n) });
  const win = fakeWin({ focused: false });

  assert.equal(badge.note(win, 'tag:/messages/t/1'), 1);
  assert.equal(badge.note(win, 'tag:/messages/t/1'), 1); // same thread replaced, not doubled
  assert.equal(badge.note(win, 'tag:/messages/t/2'), 2);
  assert.deepEqual(applied, [1, 2]);
});

test('does not badge when the target window is focused', () => {
  const applied = [];
  const badge = createBadgeTracker({ setBadgeCount: (n) => applied.push(n) });
  const win = fakeWin({ focused: true });

  assert.equal(badge.note(win, 'id:n1'), 0);
  assert.deepEqual(applied, []);
});

test('dismisses individual notifications and clears on window focus', () => {
  const applied = [];
  const badge = createBadgeTracker({ setBadgeCount: (n) => applied.push(n) });
  const win = fakeWin({ focused: false });

  badge.note(win, 'tag:chat-a');
  badge.note(win, 'tag:chat-b');
  assert.equal(badge.dismiss(win, 'tag:chat-a'), 1);
  assert.equal(badge.clearWindow(win), 0);
  assert.deepEqual(applied, [1, 2, 1, 0]);
});

test('tracks multi-account windows independently and prunes destroyed windows', () => {
  const applied = [];
  const badge = createBadgeTracker({ setBadgeCount: (n) => applied.push(n) });
  const acct1 = fakeWin({ focused: true });
  const acct2 = fakeWin({ focused: false });

  assert.equal(badge.note(acct1, 'id:1'), 0); // focused
  assert.equal(badge.note(acct2, 'id:2'), 1); // background account still badges
  assert.equal(badge.note(acct2, 'id:3'), 2);
  acct2.state.destroyed = true;
  assert.equal(badge.note(acct1, 'id:4'), 0); // destroyed window pruned
  assert.deepEqual(applied, [1, 2, 0]);
});
