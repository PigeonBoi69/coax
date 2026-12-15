// The sidebar. On a phone it becomes the tab bar along the bottom.

import { offline } from '../data/offline.js';
import { h } from '../lib/dom.js';
import { icon } from './icons.js';
import { openMenu } from './menu.js';
import { pinList } from './pin-list.js';
import { sidebarResize } from './sidebar-resize.js';

// `tab` entries stay in the phone's tab bar; the rest move under "More".
const NAV = [
  { route: 'home', label: 'Home', icon: 'home', tab: true },
  { route: 'search', label: 'Search', icon: 'search', tab: true },
  { route: 'albums', label: 'Albums', icon: 'albums', tab: true },
  { route: 'artists', label: 'Artists', icon: 'artists' },
  { route: 'tracks', label: 'Tracks', icon: 'tracks' },
  { route: 'genres', label: 'Genres', icon: 'genres' },
  { route: 'favourites', label: 'Favourites', icon: 'heart' },
  { route: 'playlists', label: 'Playlists', icon: 'playlist', tab: true },
  { route: 'radio', label: 'Radio', icon: 'radio' },
  { route: 'party', label: 'Party', icon: 'party' },
  { route: 'stats', label: 'Listening', icon: 'stats' },
  { route: 'downloads', label: 'Downloads', icon: 'download', desktop: true },
  { route: 'settings', label: 'Settings', icon: 'settings' },
];

export function sidebar(app) {
  const nav = NAV.filter((item) => !item.desktop || offline.available);
  const links = nav.map((item) => h('a', {
    href: `#/${item.route}`, class: item.tab ? '' : 'nav-extra', dataset: { nav: item.route },
  }, icon(item.icon), h('span', null, item.label)));

  const signOutItems = [
    { label: 'Log out', icon: 'logout', run: () => app.signOut(false) },
    { label: 'Log out all devices', icon: 'logout', run: () => app.signOut(true) },
  ];
  const above = (button, items) => () => {
    const box = button.getBoundingClientRect();
    openMenu({ x: box.left, y: box.top - items.length * 36 - 24 }, items);
  };

  const tucked = nav.filter((item) => !item.tab);
  const more = h('button', { class: 'nav-more' }, icon('more'), h('span', null, 'More'));
  more.addEventListener('click', above(more, [
    ...tucked.map((item) => ({ label: item.label, icon: item.icon, run: () => { location.hash = `#/${item.route}`; } })),
    'separator',
    ...signOutItems,
  ]));

  const pinned = pinList(app);

  return {
    element: h('nav', { class: 'sidebar', 'aria-label': 'Library' },
      h('div', { class: 'brand' }, h('img', { src: 'icon.svg', alt: '' }), h('span', null, 'Coax')),
      h('div', { class: 'side-scroll' }, h('div', { class: 'nav' }, links, more), pinned.element),
      sidebarResize()),
    select(route) {
      for (const link of links) {
        if (link.dataset.nav === route) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
      }
      more.classList.toggle('is-current', tucked.some((item) => item.route === route));
    },
    destroy: () => pinned.destroy(),
  };
}
