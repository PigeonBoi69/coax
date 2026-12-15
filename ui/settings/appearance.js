// Puts the appearance settings onto the page. Themes are sets of CSS variables
// selected by data-theme; the editor's colours override them inline.

import { CUSTOM_COLOURS } from './schema.js';

/** Black or white, whichever reads better on the colour. */
export function textOn(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.32 ? '#0b0d12' : '#ffffff';
}

export function applyAppearance({ theme, custom, density, playerBar }) {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.dataset.density = density;
  root.dataset.bar = playerBar;

  for (const name of Object.keys(CUSTOM_COLOURS)) {
    if (custom[name]) root.style.setProperty(name, custom[name]);
    else root.style.removeProperty(name);
  }
  if (custom['--accent']) root.style.setProperty('--accent-text', textOn(custom['--accent']));
  else root.style.removeProperty('--accent-text');

  // The phone's status bar follows the background.
  const background = getComputedStyle(root).getPropertyValue('--bg').trim();
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', background);
}
