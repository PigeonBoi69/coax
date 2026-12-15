// A small notice, always in view, while the app is offline. It also notices
// when the server comes back, so that going online is one click.

import { goOnline, serverIsDown } from '../data/connection.js';
import { offline } from '../data/offline.js';
import { h } from '../lib/dom.js';
import { icon } from './icons.js';
import { report } from './toast.js';

const RECHECK_MS = 30_000;

export function offlinePill() {
  const text = h('span', null);
  const button = h('button', { type: 'button', class: 'btn', onClick: () => report(goOnline()) }, 'Go online');
  const element = h('div', { class: 'offline-pill', role: 'status', hidden: true }, icon('offline'), text, button);
  let timer = 0;

  async function check() {
    if (!offline.active) return;
    const down = await serverIsDown();
    if (!offline.active) return;
    text.textContent = down ? 'Offline. Playing what you have downloaded.' : 'Your server is back.';
    element.classList.toggle('is-back', !down);
    timer = setTimeout(check, RECHECK_MS);
  }

  function draw() {
    clearTimeout(timer);
    element.hidden = !offline.active;
    element.classList.remove('is-back');
    text.textContent = 'Offline. Playing what you have downloaded.';
    if (offline.active) timer = setTimeout(check, RECHECK_MS / 3);
  }

  const off = offline.on('change', draw);
  draw();
  return {
    element,
    destroy() {
      off();
      clearTimeout(timer);
    },
  };
}
