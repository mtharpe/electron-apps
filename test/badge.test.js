const test = require('node:test');
const assert = require('node:assert');
const zlib = require('zlib');
const { createBadgeTracker, createBadgePng } = require('../lib/badge');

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

test('setCount applies authoritative unread count without double-counting notifications', () => {
  const applied = [];
  const badge = createBadgeTracker({ setBadgeCount: (n) => applied.push(n) });
  const win = fakeWin({ focused: false });

  // Authoritative count sets the badge immediately; a subsequent banner for the same
  // window does not double-count it.
  assert.equal(badge.setCount(win, 2), 2);
  assert.equal(badge.note(win, 'tag:/messages/t/1'), 2);
  assert.equal(badge.count(), 2);

  // Focusing the window clears notification keys without wiping a still-nonzero live count.
  win.state.focused = true;
  assert.equal(badge.clearWindow(win), 2);
  // Authoritative updates still apply while focused (e.g. reading 1 of 2 chats).
  assert.equal(badge.setCount(win, 1), 1);
  // Reporting 0 clears both explicit and notification-derived state.
  assert.equal(badge.setCount(win, 0), 0);
  assert.deepEqual(applied, [2, 1, 0]);
});

test('removeWindow clears both notification and explicit counts on close and sums across multi-account windows', () => {
  const applied = [];
  const badge = createBadgeTracker({ setBadgeCount: (n) => applied.push(n) });
  const win1 = fakeWin({ focused: false });
  const win2 = fakeWin({ focused: false });

  // Populate BOTH unread notification keys and an explicit count on win1.
  assert.equal(badge.note(win1, 'tag:/messages/t/1'), 1);
  assert.equal(badge.setCount(win1, 3), 3);
  assert.equal(badge.note(win2, 'id:1'), 4);
  assert.equal(badge.removeWindow(win1), 1);
  assert.equal(badge.removeWindow(win2), 0);
  assert.deepEqual(applied, [1, 3, 4, 1, 0]);
});

test('createBadgePng returns null for 0 and valid 16x16 RGBA PNG for positive counts', () => {
  assert.equal(createBadgePng(0), null);
  assert.equal(createBadgePng(-3), null);

  for (const n of [1, 5, 9, 12]) {
    const png = createBadgePng(n);
    assert.ok(Buffer.isBuffer(png));
    assert.equal(png.readUInt32BE(0), 0x89504e47); // PNG signature
    assert.equal(png.toString('ascii', 12, 16), 'IHDR');
    assert.equal(png.readUInt32BE(16), 16); // width
    assert.equal(png.readUInt32BE(20), 16); // height
    assert.equal(png[24], 8); // bit depth
    assert.equal(png[25], 6); // RGBA
    // Inflate IDAT to confirm valid compressed scanlines with both red circle and white glyph pixels.
    const idatLen = png.readUInt32BE(33);
    assert.equal(png.toString('ascii', 37, 41), 'IDAT');
    const raw = zlib.inflateSync(png.subarray(41, 41 + idatLen));
    assert.equal(raw.length, 16 * (1 + 16 * 4));
    let hasRed = false, hasWhite = false;
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        const off = y * (1 + 16 * 4) + 1 + x * 4;
        if (raw[off] === 0xe5 && raw[off + 1] === 0x39 && raw[off + 2] === 0x35 && raw[off + 3] === 255) hasRed = true;
        if (raw[off] === 0xff && raw[off + 1] === 0xff && raw[off + 2] === 0xff && raw[off + 3] === 255) hasWhite = true;
      }
    }
    assert.ok(hasRed && hasWhite, 'expected red badge circle and white glyph for count ' + n);
  }
  // Counts > 9 share the cached '9+' PNG.
  assert.strictEqual(createBadgePng(10), createBadgePng(99));
});
