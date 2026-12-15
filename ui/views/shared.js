import { h } from '../lib/dom.js';
import { icon } from '../components/icons.js';
import { report } from '../components/toast.js';

export function viewHead(title, ...tools) {
  return h('header', { class: 'view-head' }, h('h1', null, title), ...tools);
}

export function notice(title, text, action) {
  return h('div', { class: 'notice' },
    h('h2', null, title),
    text && h('p', null, text),
    action && h('button', { class: 'btn', onClick: action.run }, action.label));
}

export const loading = () => h('div', { class: 'notice', role: 'status' }, 'Loading…');

/** Play and Shuffle for whatever `songs()` resolves to. */
export function playButtons(app, songs, { shuffled = songs } = {}) {
  const start = (source, shuffle) => () => report(source().then((list) => app.player.playSongs(list, { shuffle })));
  return [
    h('button', { class: 'btn btn-primary', onClick: start(songs, false) }, icon('play'), 'Play'),
    h('button', { class: 'btn', onClick: start(shuffled, true) }, icon('shuffle'), 'Shuffle'),
  ];
}
