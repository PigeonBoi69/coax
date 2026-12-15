// Favourite hearts and star ratings. Every copy of an item on screen is updated
// together when it changes.

import { annotations, library } from '../data/library.js';
import { h } from '../lib/dom.js';
import { icon } from './icons.js';
import { report } from './toast.js';

export function favouriteButton(item) {
  const button = h('button', {
    class: 'icon-btn fav',
    dataset: { fav: item.id },
    onClick: (event) => {
      event.stopPropagation();
      report(library.setStarred(item, button.getAttribute('aria-pressed') !== 'true'));
    },
    onDblclick: (event) => event.stopPropagation(),
  }, icon('heart'));
  paintFavourite(button, Boolean(item.starred));
  return button;
}

function paintFavourite(button, on) {
  button.setAttribute('aria-pressed', String(on));
  const label = on ? 'Remove from favourites' : 'Add to favourites';
  button.setAttribute('aria-label', label);
  button.title = label;
}

export function ratingStars(item) {
  const group = h('span', { class: 'rating', role: 'group', 'aria-label': 'Rating', dataset: { rating: item.id } });
  for (let value = 1; value <= 5; value++) {
    group.append(h('button', {
      'aria-label': `Rate ${value} of 5`,
      onClick: (event) => {
        event.stopPropagation();
        // Clicking the current rating clears it.
        const current = group.querySelectorAll('.is-on').length;
        report(library.setRating(item, current === value ? 0 : value));
      },
      onDblclick: (event) => event.stopPropagation(),
    }, icon('star')));
  }
  paintRating(group, item.userRating ?? 0);
  return group;
}

function paintRating(group, rating) {
  group.classList.toggle('is-set', rating > 0);
  [...group.children].forEach((star, i) => star.classList.toggle('is-on', i < rating));
}

annotations.on('change', ({ id, changes }) => {
  const key = CSS.escape(id);
  if ('starred' in changes) {
    for (const button of document.querySelectorAll(`[data-fav="${key}"]`)) paintFavourite(button, Boolean(changes.starred));
  }
  if ('userRating' in changes) {
    for (const group of document.querySelectorAll(`[data-rating="${key}"]`)) paintRating(group, changes.userRating ?? 0);
  }
});
