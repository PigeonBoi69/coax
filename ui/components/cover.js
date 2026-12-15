import { api } from '../data/client.js';
import { toneFor } from '../lib/colour.js';
import { h } from '../lib/dom.js';
import { icon } from './icons.js';

/** "The Quiet Municipal" becomes "QM". */
function initials(name) {
  const words = name.replace(/^(the|a|an)\s+/i, '').split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word));
  return words.slice(0, 2).map((word) => [...word][0].toUpperCase()).join('');
}

/** Artwork over a placeholder, which stays if there is no art or it fails. */
export function cover(coverArt, size, { round = false, initialsOf = '' } = {}) {
  const box = h('div', { class: `cover${round ? ' is-round' : ''}${initialsOf ? ' has-initials' : ''}` },
    initialsOf ? h('span', { class: 'initials', 'aria-hidden': 'true' }, initials(initialsOf)) : icon('disc'));
  if (initialsOf) box.style.setProperty('--tone', toneFor(initialsOf));
  if (coverArt) {
    box.append(h('img', {
      src: api.artUrl(coverArt, size),
      alt: '',
      loading: 'lazy',
      decoding: 'async',
      draggable: 'false',
      onError: (event) => event.target.remove(),
    }));
  }
  return box;
}
