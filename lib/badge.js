const zlib = require('zlib');

// App-icon badge count driven by unread notifications across open windows.
// Kept free of Electron imports (like lib/idle-reload.js) so the state machine
// (unfocused increment, tag deduplication, programmatic dismiss, focus/close clear)
// and Windows overlay PNG encoder are directly unit-testable with no module-graph edges.

const MAX_KEYS_PER_WINDOW = 100;

// --- Minimal 16x16 RGBA PNG encoder for Windows taskbar overlay badges -----------------
// Electron's app.setBadgeCount() is macOS/Linux-only; Windows badges taskbar buttons via
// BrowserWindow.setOverlayIcon(nativeImage, description). Generating a 16x16 circle PNG
// in pure Node keeps zero runtime dependencies and needs no offscreen renderer.
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const tag = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([tag, data])), 0);
  return Buffer.concat([len, tag, data, crcBuf]);
}

// 4x5 pixel glyphs for digits 1..9 and '+'.
const GLYPHS = {
  '1': ['..#.', '.##.', '..#.', '..#.', '.###'],
  '2': ['.##.', '#..#', '..#.', '.#..', '####'],
  '3': ['###.', '...#', '.##.', '...#', '###.'],
  '4': ['#..#', '#..#', '####', '...#', '...#'],
  '5': ['####', '#...', '###.', '...#', '###.'],
  '6': ['.##.', '#...', '###.', '#..#', '.##.'],
  '7': ['####', '...#', '..#.', '.#..', '.#..'],
  '8': ['.##.', '#..#', '.##.', '#..#', '.##.'],
  '9': ['.##.', '#..#', '.###', '...#', '.##.'],
  '+': ['....', '..#.', '.###', '..#.', '....'],
};

const pngCache = new Map();
function createBadgePng(count) {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  if (n === 0) return null;
  const label = n > 9 ? '9+' : String(n);
  if (pngCache.has(label)) return pngCache.get(label);

  const size = 16;
  const stride = 1 + size * 4;
  const raw = Buffer.alloc(stride * size);
  const cx = 7.5, cy = 7.5, r = 7.4;

  for (let y = 0; y < size; y++) {
    raw[y * stride] = 0; // filter: None
    for (let x = 0; x < size; x++) {
      const dist = Math.hypot(x - cx, y - cy);
      if (dist > r) continue;
      // Soft anti-aliased edge on the outer pixel ring.
      const alpha = dist > r - 1 ? Math.round((r - dist) * 255) : 255;
      const off = y * stride + 1 + x * 4;
      raw[off] = 0xe5;     // R (#e53935 red)
      raw[off + 1] = 0x39; // G
      raw[off + 2] = 0x35; // B
      raw[off + 3] = alpha;
    }
  }

  // Stamp white glyph(s) centered inside the red badge.
  const chars = label.split('');
  const totalW = chars.length * 4 + (chars.length - 1);
  let ox = Math.floor((size - totalW) / 2);
  const oy = 5;
  for (const ch of chars) {
    const g = GLYPHS[ch];
    if (g) {
      for (let gy = 0; gy < g.length; gy++) {
        for (let gx = 0; gx < g[gy].length; gx++) {
          if (g[gy][gx] !== '#') continue;
          const px = ox + gx, py = oy + gy;
          if (px < 0 || px >= size || py < 0 || py >= size) continue;
          const off = py * stride + 1 + px * 4;
          raw[off] = 0xff;
          raw[off + 1] = 0xff;
          raw[off + 2] = 0xff;
          raw[off + 3] = 0xff;
        }
      }
    }
    ox += 5;
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  pngCache.set(label, png);
  return png;
}

function createBadgeTracker(opts) {
  const applyCount = (opts && opts.setBadgeCount) || (() => {});
  // win -> Set<string> of unread notification keys (for apps that only post notifications)
  const unread = new Map();
  // win -> positive integer authoritative unread count (for pages/scripts that report
  // their real unread total via navigator.setAppBadge, e.g. Messenger's chat-list watcher).
  // Kept separate from `unread` so focusing a window clears notification-derived badges
  // without wiping a still-nonzero live unread count, and posting a banner for a chat that
  // is already counted in `explicit` does not double-badge.
  const explicit = new Map();
  let lastApplied = 0;

  function computeTotal(prune) {
    let total = 0;
    const counted = new Set();
    for (const [win, n] of explicit) {
      if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) {
        if (prune) explicit.delete(win);
        continue;
      }
      counted.add(win);
      total += n;
    }
    for (const [win, keys] of unread) {
      if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) {
        if (prune) unread.delete(win);
        continue;
      }
      if (counted.has(win)) continue;
      total += keys.size;
    }
    return total;
  }

  function sync() {
    const total = computeTotal(true);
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

  // Set an authoritative unread count for `win`. Applies even while `win` is focused so
  // remaining unread threads keep badging until read; setting 0 clears both the explicit
  // count and any stale notification keys for that window.
  function setCount(win, n) {
    if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) return sync();
    const clamped = Math.min(9999, Math.max(0, Math.floor(Number(n) || 0)));
    if (clamped === 0) {
      explicit.delete(win);
      unread.delete(win);
    } else {
      explicit.set(win, clamped);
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

  // Called on window focus: clears notification-derived badges while leaving any
  // authoritative live count intact until the page itself reports those items read.
  function clearWindow(win) {
    if (!unread.has(win)) return sync();
    unread.delete(win);
    return sync();
  }

  // Called when a window closes: drop both notification-derived and explicit counts.
  function removeWindow(win) {
    unread.delete(win);
    explicit.delete(win);
    return sync();
  }

  function count() {
    return computeTotal(false);
  }

  return { note, setCount, dismiss, clearWindow, removeWindow, count };
}

module.exports = { createBadgeTracker, createBadgePng };
