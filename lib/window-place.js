// Where each account window was: its monitor, position, size and whether it was maximized,
// so it reopens there. Per app, in <userData>/window-place.json, keyed by slot.
//
// Why: on GNOME every new window went to the primary monitor (and the user kept the mail
// apps on a side one). An app cannot place its own window under Wayland, so this only takes
// effect when main.js runs the app through XWayland (ELECTRON_APPS_X11=1); under Wayland the
// saved position is simply not honoured.
//
// A saved place is only used while its monitor is still connected -- same bounds as when it
// was saved. Undocked, the side monitor is gone and the window opens where it would anyway,
// rather than off-screen; docked again, it goes back.
const path = require('path');
const fs = require('fs');
const { app, screen } = require('electron');

let places = null;

function placeFile() {
  // userData depends on app.setName(); only called after it.
  return path.join(app.getPath('userData'), 'window-place.json');
}

function load() {
  if (places) return places;
  try {
    const parsed = JSON.parse(fs.readFileSync(placeFile(), 'utf8'));
    // A hand-edited/truncated file can be an array, string or null; treat anything but a
    // plain object as "no saved places" rather than letting it fail silently on write.
    places = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (e) { places = {}; }
  return places;
}

function write() {
  try {
    const tmp = placeFile() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(places) + '\n');
    fs.renameSync(tmp, placeFile());
  } catch (e) { /* losing a position is not worth failing over */ }
}

const sameRect = (a, b) => !!a && !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

// BrowserWindow options for the slot's saved place, or {} to let the desktop decide.
function savedPlace(slot) {
  const p = load()[slot];
  if (!p || !p.bounds || !p.display) return {};
  const b = p.bounds;
  // window-restore.js validates its geometry; this file must too. A non-numeric or
  // non-positive bound is handed straight to `new BrowserWindow`, which throws on the
  // startup path (leaving no window at all).
  if (!['x', 'y', 'width', 'height'].every((k) => Number.isFinite(b[k]))) return {};
  if (!(b.width > 0 && b.height > 0)) return {};
  const display = screen.getAllDisplays().find((d) => sameRect(d.bounds, p.display));
  if (!display) return {};
  const { x, y, width, height } = b;
  return { x, y, width, height, __maximized: !!p.maximized };
}

// True when `bounds` overlaps at least one currently-connected display enough to be visible
// and reachable. Guards fallback bounds from restore.json so undocking a side monitor cannot
// place a window off-screen after savedPlace() intentionally declined the disconnected display.
function isBoundsVisible(bounds) {
  if (!bounds || !['x', 'y', 'width', 'height'].every((k) => Number.isFinite(bounds[k]))) return false;
  if (!(bounds.width > 0 && bounds.height > 0)) return false;
  const minW = Math.min(bounds.width, 100);
  const minH = Math.min(bounds.height, 100);
  return screen.getAllDisplays().some((d) => {
    const area = d.workArea || d.bounds;
    const overlapW = Math.min(bounds.x + bounds.width, area.x + area.width) - Math.max(bounds.x, area.x);
    const overlapH = Math.min(bounds.y + bounds.height, area.y + area.height) - Math.max(bounds.y, area.y);
    return overlapW >= minW && overlapH >= minH;
  });
}

// Keep the slot's place current as the user moves or resizes the window, and at close.
function track(slot, win) {
  let t = null;
  const remember = () => {
    if (win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return;
    const bounds = win.getNormalBounds();
    const display = screen.getDisplayMatching(win.getBounds()).bounds;
    load()[slot] = { bounds, maximized: win.isMaximized(), display };
    write();
  };
  const soon = () => { if (t) clearTimeout(t); t = setTimeout(() => { t = null; remember(); }, 500); };
  // 'move' fires on all platforms; Electron's 'moved' is macOS/Windows-only and never fires
  // on Linux (the X11 target this module was written for). `soon` debounces drag bursts.
  win.on('move', soon);
  win.on('resize', soon);
  win.on('maximize', soon);
  win.on('unmaximize', soon);
  win.on('close', () => { if (t) { clearTimeout(t); t = null; } remember(); });
}

module.exports = { savedPlace, isBoundsVisible, track };
