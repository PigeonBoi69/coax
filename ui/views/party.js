import { icon } from '../components/icons.js';
import { toast } from '../components/toast.js';
import { h, replace } from '../lib/dom.js';
import { qrSvg } from '../lib/qr.js';
import { viewHead } from './shared.js';

const LOOPBACK = /^(localhost|127\.|\[?::1\]?$)/;

/** The address a guest should open, or null if this app is only reachable from here. */
export function guestLink(state, location) {
  const origin = state.origin ?? (LOOPBACK.test(location.hostname) ? null : location.origin);
  return origin ? `${origin}/party/${state.token}` : null;
}

export function party(app, el) {
  const { party: host } = app;
  const body = h('div', { class: 'party view-pad' });
  el.append(viewHead('Party'), body);

  function form(state) {
    const name = h('input', { type: 'text', maxlength: '40', placeholder: 'Party', 'aria-label': 'Party name' });
    const hours = h('select', { 'aria-label': 'How long it lasts' }, state.hours.map((n) =>
      h('option', { value: String(n), selected: n === 4 }, `${n} ${n === 1 ? 'hour' : 'hours'}`)));
    const lan = h('input', { type: 'checkbox', checked: true, id: 'party-lan' });
    const start = h('button', {
      class: 'btn btn-primary',
      onClick: async () => {
        start.disabled = true;
        try {
          await host.start({ name: name.value, hours: Number(hours.value), lanOnly: lan.checked });
        } catch (error) {
          toast(error.message, { error: true });
          start.disabled = false;
        }
      },
    }, icon('party'), 'Start party');
    return h('div', { class: 'party-start' },
      h('p', { class: 'party-lede' }, 'Let friends add songs from their phones. They scan a code, search your library and add to your queue. They see nothing else: no playlists, no settings, no logins.'),
      h('div', { class: 'setting' }, h('div', { class: 'setting-text' }, h('strong', null, 'Name')), h('div', { class: 'setting-controls' }, name)),
      h('div', { class: 'setting' }, h('div', { class: 'setting-text' }, h('strong', null, 'Lasts')), h('div', { class: 'setting-controls' }, hours)),
      h('div', { class: 'setting' },
        h('label', { class: 'setting-text', for: 'party-lan' }, h('strong', null, 'Only people on my network'),
          h('span', { class: 'setting-note' }, 'Guests from the internet are turned away. Behind a reverse proxy this needs TRUST_PROXY to be set correctly.')),
        h('div', { class: 'setting-controls' }, lan)),
      start);
  }

  function running(state) {
    const link = guestLink(state, location);
    const recent = host.recent.map((request) => h('li', null,
      h('strong', null, request.title), h('span', { class: 'faint' }, [request.artist, request.by && `added by ${request.by}`].filter(Boolean).join(' · '))));
    const stop = h('button', {
      class: 'btn',
      onClick: async () => {
        try {
          await host.stop();
        } catch (error) {
          toast(error.message, { error: true });
        }
      },
    }, 'End party');
    const until = new Date(state.expires).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    if (!link) {
      return h('div', { class: 'party-live' },
        h('h2', null, state.name),
        h('p', { class: 'party-lede' }, 'The party is on, but this address only works on this computer, so a phone could not open it. Open Coax by its network address, or set PUBLIC_URL on the server, then start again.'),
        stop);
    }
    const qr = h('div', { class: 'party-qr', role: 'img', 'aria-label': `QR code for ${link}` });
    qr.innerHTML = qrSvg(link);
    return h('div', { class: 'party-live' },
      h('h2', null, state.name),
      h('div', { class: 'party-grid' },
        qr,
        h('div', { class: 'party-side' },
          h('p', { class: 'party-lede' }, 'Point a phone’s camera at the code, or open the link.'),
          h('p', null, h('code', { class: 'party-link' }, link)),
          h('div', { class: 'party-actions' },
            h('button', {
              class: 'btn',
              onClick: () => navigator.clipboard?.writeText(link).then(() => toast('Link copied.'), () => toast('Could not copy.', { error: true })),
            }, 'Copy link'), stop),
          h('p', { class: 'setting-note' }, `Open until ${until}. ${state.lanOnly ? 'Only people on your network can join.' : 'Anyone with the link can join.'} ${state.added} ${state.added === 1 ? 'song' : 'songs'} added so far.`))),
      recent.length ? h('section', null, h('h3', null, 'Just added'), h('ul', { class: 'party-recent' }, recent)) : null);
  }

  function draw(state = host.state) {
    if (!state.hours) {
      replace(body, h('p', { class: 'faint' }, 'Loading…'));
      return;
    }
    replace(body, state.active ? running(state) : form(state),
      state.needsLan ? h('p', { class: 'setting-note' }, 'This computer is not on a network yet, so nobody could join. Connect to Wi-Fi first.') : null);
  }

  const offs = [host.on('change', draw)];
  host.refresh().then(() => draw(), (error) => toast(error.message, { error: true }));
  draw();
  return () => offs.forEach((off) => off());
}
