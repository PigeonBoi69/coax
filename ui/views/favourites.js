import { library } from '../data/library.js';
import { albumCard, artistCard } from '../components/cards.js';
import { trackHead, trackTable } from '../components/tracks.js';
import { h, replace } from '../lib/dom.js';
import { notice, playButtons, viewHead } from './shared.js';

const TABS = { songs: 'Tracks', albums: 'Albums', artists: 'Artists' };

export async function favourites(app, el, { tab }) {
  const current = Object.hasOwn(TABS, tab ?? '') ? tab : 'songs';
  const data = await library.starred();

  const tabs = h('div', { class: 'tabs', role: 'tablist' }, Object.entries(TABS).map(([key, label]) =>
    h('button', {
      role: 'tab',
      'aria-selected': String(key === current),
      onClick: () => { location.hash = `#/favourites/${key}`; },
    }, `${label} ${data[key].length}`)));
  el.append(viewHead('Favourites', tabs));

  if (!data[current].length) {
    el.append(notice('No favourites yet', `Use the heart on any ${current === 'songs' ? 'track' : current.slice(0, -1)} to keep it here.`));
    return null;
  }

  if (current === 'songs') {
    const actions = h('div', { class: 'view-pad hero-actions' });
    replace(actions, playButtons(app, async () => data.songs));
    const table = trackTable(app, { scroller: el, songs: () => data.songs });
    el.append(actions, h('div', { class: 'tracks' }, trackHead(), table.element));
    table.draw();
    return table.destroy;
  }

  const card = current === 'albums' ? albumCard : artistCard;
  el.append(h('div', { class: 'view-pad' }, h('div', { class: 'grid' }, data[current].map((item) => card(app, item)))));
  return null;
}
