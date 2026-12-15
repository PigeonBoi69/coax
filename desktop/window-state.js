// Remembers where the window was, so it opens the same way next time.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const DEFAULT = { width: 1280, height: 820 };

export function loadWindowState(dataDir, visibleArea) {
  try {
    const saved = JSON.parse(readFileSync(join(dataDir, 'window.json'), 'utf8'));
    const size = { width: Math.max(900, Number(saved.width)), height: Math.max(600, Number(saved.height)) };
    if (!Number.isFinite(size.width) || !Number.isFinite(size.height)) return DEFAULT;
    const { x, y } = saved;
    // Only restore the position if some of the window would still be on a screen.
    const onScreen = Number.isFinite(x) && Number.isFinite(y) && visibleArea(x, y, size.width, size.height);
    return { ...size, ...(onScreen ? { x, y } : {}), maximized: saved.maximized === true };
  } catch {
    return DEFAULT;
  }
}

export function saveWindowState(dataDir, win) {
  const maximized = win.isMaximized();
  const { x, y, width, height } = maximized ? win.getNormalBounds() : win.getBounds();
  try {
    writeFileSync(join(dataDir, 'window.json'), JSON.stringify({ x, y, width, height, maximized }));
  } catch {
    // Not worth interrupting someone for.
  }
}
