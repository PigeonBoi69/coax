// "Play on…": lists the devices signed in to this account and moves playback
// between them.

import { h } from '../lib/dom.js';
import { statusText } from '../relay/client.js';
import { icon } from './icons.js';
import { openMenu } from './menu.js';
import { report } from './toast.js';

const KIND_ICON = { desktop: 'monitor', phone: 'phone', android: 'phone', web: 'monitor', other: 'monitor' };

export function deviceItems(crossplay) {
  const items = [];
  const online = crossplay.status === 'online';
  items.push({
    element: h('div', { class: 'device-head' }, h('strong', null, 'Play on'),
      !online && h('span', null, statusText(crossplay.client ?? { status: crossplay.status, message: '' }))),
  });
  if (!online) return items;
  for (const device of crossplay.devices) {
    if (!device.canPlay) continue;
    const here = device.id === crossplay.self;
    const playing = device.id === crossplay.activeId && crossplay.activeOnline;
    items.push({
      icon: playing ? 'check' : KIND_ICON[device.type] ?? 'monitor',
      label: `${device.name}${here ? ' (this device)' : ''}${playing ? ' · playing' : ''}`,
      run: () => report(crossplay.transferTo(device.id)),
    });
  }
  if (items.length === 1) items.push({ element: h('p', { class: 'device-empty' }, 'No other devices are signed in.') });
  return items;
}

/** A button for the player bar. Opens the list; shows which device is in use. */
export function devicePicker(app) {
  const { crossplay } = app;
  const button = h('button', {
    type: 'button',
    class: 'icon-btn device-btn',
    'aria-label': 'Play on another device',
    title: 'Play on another device',
    onClick: () => {
      const { left, top, width } = button.getBoundingClientRect();
      const items = deviceItems(crossplay);
      openMenu({ x: left + width, y: Math.max(8, top - 24 - items.length * 38) }, items);
    },
  }, icon('devices'));
  const badge = h('span', { class: 'remote-badge', hidden: true });

  function draw() {
    const other = crossplay.controlling;
    badge.hidden = !other;
    badge.textContent = other ? `On ${other.name}` : '';
    button.classList.toggle('is-remote', Boolean(other));
    button.hidden = crossplay.status === 'idle' || crossplay.status === 'unconfigured' || crossplay.status === 'replaced';
  }
  const off = crossplay.on('change', draw);
  draw();
  return { button, badge, destroy: off };
}
