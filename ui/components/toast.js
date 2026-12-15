import { h } from '../lib/dom.js';

let holder;

export function toast(message, { error = false } = {}) {
  if (!holder?.isConnected) {
    holder = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });
    document.body.append(holder);
  }
  const note = h('div', { class: `toast${error ? ' is-error' : ''}` }, message);
  holder.append(note);
  setTimeout(() => note.remove(), error ? 6000 : 2500);
}

/** For actions started from a click, so a failure is never silent. */
export const report = (promise) => Promise.resolve(promise).catch((error) => toast(error.message, { error: true }));
