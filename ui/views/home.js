import { library } from '../data/library.js';
import { albumCard } from '../components/cards.js';
import { icon } from '../components/icons.js';
import { report } from '../components/toast.js';
import { h, replace } from '../lib/dom.js';
import { viewHead } from './shared.js';

const SHELVES = [
  ['recent', 'Recently played', 'Albums you play will collect here.'],
  ['newest', 'Recently added', 'Nothing has been added yet.'],
  ['frequent', 'Most played', 'Play a few albums and your regulars will show up.'],
  ['random', 'Something random', 'The library is empty.'],
];

export async function home(app, el) {
  const shuffleAll = h('button', {
    class: 'btn',
    onClick: () => report(library.randomSongs().then((songs) => app.player.playSongs(songs))),
  }, icon('shuffle'), 'Shuffle library');

  const shelves = h('div', { class: 'view-pad' });
  el.append(viewHead('Home', shuffleAll), shelves);

  replace(shelves, await Promise.all(SHELVES.map(async ([type, title, empty]) => {
    const { albums } = await library.albums({ type, size: 18 });
    return h('section', { class: 'shelf' },
      h('div', { class: 'shelf-head' },
        h('h2', null, title),
        albums.length > 0 && h('a', { href: `#/albums/${type}` }, 'See all')),
      albums.length
        ? h('div', { class: 'shelf-row' }, albums.map((album) => albumCard(app, album)))
        : h('p', { class: 'shelf-empty' }, empty));
  })));
}
