import { api } from '../data/client.js';
import { toast } from '../components/toast.js';
import { h, replace } from '../lib/dom.js';
import { applyAppearance } from '../settings/appearance.js';
import {
  BITRATES, CUSTOM_COLOURS, isColour, QUALITY_MODES, sanitizeCustom, THEMES,
} from '../settings/schema.js';
import { settings } from '../settings/settings.js';
import { viewHead } from './shared.js';

const MODE_HELP = {
  original: 'Plays your files exactly as they are. Coax only converts one if this browser cannot play it.',
  auto: 'Plays the original when it fits under the limit, and converts when it does not.',
  opus: 'Converts to Opus, which sounds good at low bitrates.',
  mp3: 'Converts to MP3, which plays everywhere.',
};

/** A row of mutually exclusive choices. */
function choices(label, options, value, onChoose) {
  const group = h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': label });
  for (const [key, text] of Object.entries(options)) {
    group.append(h('button', {
      type: 'button',
      role: 'radio',
      'aria-checked': String(key === value),
      onClick: (event) => {
        for (const button of group.children) button.setAttribute('aria-checked', 'false');
        event.currentTarget.setAttribute('aria-checked', 'true');
        onChoose(key);
      },
    }, text));
  }
  return group;
}

const row = (title, help, control) => h('div', { class: 'setting' },
  h('div', { class: 'setting-text' }, h('strong', null, title), help && h('span', null, help)),
  control);

const card = (title, ...rows) => h('section', { class: 'settings-card' }, h('h2', null, title), rows);

function qualityRow(network, title) {
  const help = h('span', null, MODE_HELP[settings.values.quality[network].mode]);
  const set = (changes) => settings.update({
    quality: { ...settings.values.quality, [network]: { ...settings.values.quality[network], ...changes } },
  });

  const limit = h('select', {
    'aria-label': `${title}: bitrate limit`,
    onChange: () => set({ bitRate: Number(limit.value) }),
  }, BITRATES.map((rate) => h('option', {
    value: String(rate),
    selected: rate === settings.values.quality[network].bitRate,
  }, `${rate} kbps`)));
  limit.hidden = settings.values.quality[network].mode === 'original';

  return h('div', { class: 'setting' },
    h('div', { class: 'setting-text' }, h('strong', null, title), help),
    h('div', { class: 'setting-controls' },
      choices(title, QUALITY_MODES, settings.values.quality[network].mode, (mode) => {
        help.textContent = MODE_HELP[mode];
        limit.hidden = mode === 'original';
        set({ mode });
      }),
      limit));
}

function streaming() {
  const where = h('span', null);
  const describe = () => {
    where.textContent = `Using the ${settings.network === 'lan' ? 'local network' : 'away from home'} setting now.`;
  };
  describe();

  const network = h('select', {
    'aria-label': 'Which connection this device is on',
    onChange: () => {
      settings.networkChoice = network.value;
      describe();
    },
  }, [
    ['auto', `Detect (${settings.detected === 'lan' ? 'local' : 'away'})`],
    ['lan', 'Always local'],
    ['remote', 'Always away'],
  ].map(([value, label]) => h('option', { value, selected: value === settings.networkChoice }, label)));

  return card('Streaming quality',
    qualityRow('lan', 'On your local network'),
    qualityRow('remote', 'Away from home'),
    h('div', { class: 'setting' },
      h('div', { class: 'setting-text' }, h('strong', null, 'This device'), where),
      network));
}

/** Small mock of each theme, drawn with that theme's own variables. */
function themeSwatches(onPick) {
  return h('div', { class: 'themes', role: 'radiogroup', 'aria-label': 'Theme' }, Object.entries(THEMES).map(([key, name]) =>
    h('button', {
      type: 'button',
      class: 'theme',
      role: 'radio',
      'aria-checked': String(key === settings.values.theme),
      dataset: { pick: key },
      onClick: () => onPick(key),
    },
    h('span', { class: 'theme-preview', dataset: { theme: key } },
      h('i', { class: 'p-side' }), h('i', { class: 'p-title' }), h('i', { class: 'p-line' }),
      h('i', { class: 'p-dot p-1' }), h('i', { class: 'p-dot p-2' }), h('i', { class: 'p-dot p-3' }),
      h('i', { class: 'p-bar' })),
    name)));
}

/** The colour a variable currently resolves to, as #rrggbb for a colour input. */
function currentColour(name) {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  if (isColour(value)) return value;
  // Translucent or named values: ask the canvas what they come to.
  const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  context.canvas.width = context.canvas.height = 1;
  context.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
  context.fillRect(0, 0, 1, 1);
  context.fillStyle = value;
  context.fillRect(0, 0, 1, 1);
  const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
  return `#${[r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}

function exportTheme() {
  const { theme, custom } = settings.values;
  const file = new Blob([JSON.stringify({ coaxTheme: 1, theme, custom }, null, 2)], { type: 'application/json' });
  const link = h('a', { href: URL.createObjectURL(file), download: `coax-theme-${theme}.json` });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function appearance() {
  const editor = h('div', { class: 'colours' });

  const drawEditor = () => replace(editor, Object.entries(CUSTOM_COLOURS).map(([name, label]) => {
    const input = h('input', {
      type: 'color',
      value: currentColour(name),
      // Preview while dragging; save when the picker closes.
      onInput: () => applyAppearance({ ...settings.values, custom: { ...settings.values.custom, [name]: input.value } }),
      onChange: () => settings.update({ custom: { ...settings.values.custom, [name]: input.value } }),
    });
    return h('label', { class: 'colour' }, input, label);
  }));

  const swatches = themeSwatches((theme) => {
    // A new theme starts from its own colours.
    settings.update({ theme, custom: {} });
    for (const button of swatches.children) button.setAttribute('aria-checked', String(button.dataset.pick === theme));
    drawEditor();
  });

  const file = h('input', {
    type: 'file',
    accept: 'application/json,.json',
    class: 'visually-hidden',
    tabindex: '-1',
    onChange: async () => {
      try {
        const data = JSON.parse(await file.files[0].text());
        if (data.coaxTheme !== 1 || !Object.hasOwn(THEMES, data.theme)) throw new Error('not a theme');
        settings.update({ theme: data.theme, custom: sanitizeCustom(data.custom) });
        for (const button of swatches.children) button.setAttribute('aria-checked', String(button.dataset.pick === data.theme));
        drawEditor();
        toast('Theme imported.');
      } catch {
        toast('That file is not a Coax theme.', { error: true });
      }
      file.value = '';
    },
  });
  drawEditor();

  return card('Appearance',
    swatches,
    h('div', { class: 'setting stacked' },
      h('div', { class: 'setting-text' }, h('strong', null, 'Your colours'), h('span', null, 'Change any of these on top of the theme.')),
      editor,
      h('div', { class: 'setting-controls' },
        h('button', { class: 'btn', onClick: () => { settings.update({ custom: {} }); drawEditor(); } }, 'Reset colours'),
        h('button', { class: 'btn', onClick: exportTheme }, 'Export theme'),
        h('button', { class: 'btn', onClick: () => file.click() }, 'Import theme'),
        file)));
}

function layout() {
  const { values } = settings;
  return card('Layout',
    row('Spacing', 'Compact fits more on screen.',
      choices('Spacing', { comfortable: 'Comfortable', compact: 'Compact' }, values.density, (density) => settings.update({ density }))),
    h('div', { class: 'setting desktop-only' },
      h('div', { class: 'setting-text' }, h('strong', null, 'Player bar')),
      choices('Player bar', { bottom: 'Bottom', top: 'Top' }, values.playerBar, (playerBar) => settings.update({ playerBar }))),
    row('Albums and artists', null,
      choices('Albums and artists', { grid: 'Grid', list: 'List' }, values.layout, (value) => settings.update({ layout: value }))));
}

function playback() {
  const toggle = h('button', {
    type: 'button',
    class: 'switch',
    role: 'switch',
    'aria-checked': String(settings.values.autoplay),
    'aria-label': 'Autoplay',
    onClick: () => {
      settings.update({ autoplay: !settings.values.autoplay });
      toggle.setAttribute('aria-checked', String(settings.values.autoplay));
    },
  });
  return card('Playback',
    row('Autoplay', 'When the queue runs out, keep going with songs like the last one you played.', toggle));
}

export function settingsView(app, el) {
  const { account } = app;
  const signOut = (everywhere) => () => app.signOut(everywhere);
  let version = null;
  const about = h('span', null, `Navidrome ${account.server.version}`);
  api.config().then((config) => {
    version = config.version;
    about.textContent = `Coax ${version} · Navidrome ${account.server.version}`;
  }, () => {});

  el.append(viewHead('Settings'), h('div', { class: 'view-pad settings' },
    playback(),
    streaming(),
    appearance(),
    layout(),
    card('Account',
      row(account.username, account.server.url,
        h('div', { class: 'setting-controls' },
          h('button', { class: 'btn', onClick: signOut(false) }, 'Log out'),
          h('button', { class: 'btn', onClick: signOut(true) }, 'Log out all devices')))),
    h('p', { class: 'about' }, about)));
}
