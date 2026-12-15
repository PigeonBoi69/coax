import { api } from '../data/client.js';
import { downloads } from '../data/downloads.js';
import { download } from '../components/playlist-actions.js';
import { toast } from '../components/toast.js';
import { pins } from '../data/pins.js';
import { icon } from '../components/icons.js';
import { h, replace } from '../lib/dom.js';
import { sanitizePins } from '../playlists/pins.js';
import { statusText } from '../relay/client.js';
import { applyAppearance } from '../settings/appearance.js';
import { fill } from '../components/transport.js';
import { ACTIONS, comboOf, DEFAULT_KEYS, showCombo } from '../lib/shortcuts.js';
import { platform } from '../platform.js';
import { EQ_PRESETS, presetFor } from '../player/audio-math.js';
import {
  BITRATES, CUSTOM_COLOURS, DOWNLOAD_MODES, EQ_BANDS, EQ_LIMIT, isColour, MAX_CROSSFADE, PREAMP_LIMIT, QUALITY_MODES,
  REPLAY_GAIN_MODES, sanitizeCustom, sanitizeSettings, STORAGE_LIMITS, THEMES,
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

  return card('Transcoding',
    qualityRow('lan', 'On your local network'),
    qualityRow('remote', 'Away from home'),
    h('div', { class: 'setting' },
      h('div', { class: 'setting-text' }, h('strong', null, 'This device'), where),
      network));
}

const DOWNLOAD_HELP = {
  original: 'Saves each file exactly as it is on your server.',
  opus: 'Converts as it downloads. Small files that sound good.',
  mp3: 'Converts as it downloads. Plays on anything.',
};

function devicesCard(app) {
  const { crossplay, device } = app;
  if (!crossplay) return null;

  const status = h('span', null);
  const list = h('ul', { class: 'device-list' });
  const retry = h('button', { class: 'btn', onClick: () => crossplay.client.retry() }, 'Reconnect');

  const name = h('input', {
    type: 'text', maxlength: '40', value: device.name, 'aria-label': 'This device’s name',
    onChange: () => {
      device.name = name.value;
      name.value = device.name;
      crossplay.rename(device.name);
      draw();
    },
  });

  function draw() {
    status.textContent = statusText(crossplay.client);
    retry.hidden = ['online', 'connecting', 'idle'].includes(crossplay.status);
    replace(list, ...crossplay.devices.map((d) => h('li', { class: d.id === crossplay.activeId ? 'is-active' : '' },
      icon(d.type === 'phone' || d.type === 'android' ? 'phone' : 'monitor'),
      h('span', null, `${d.name}${d.id === crossplay.self ? ' (this device)' : ''}`),
      h('small', null, d.id === crossplay.activeId && crossplay.activeOnline ? 'Playing' : ''))));
  }
  crossplay.on('change', draw);
  draw();

  const rows = [
    row('Crossplay', 'See what your other devices are playing, control them, and move playback between them at the same position. Only your own devices appear.', null),
    h('div', { class: 'setting' },
      h('div', { class: 'setting-text' }, h('strong', null, 'This device'), h('span', null, 'The name other devices see.')),
      h('div', { class: 'setting-controls' }, name)),
    h('div', { class: 'setting' },
      h('div', { class: 'setting-text' }, h('strong', null, 'Connection'), status),
      h('div', { class: 'setting-controls' }, retry)),
  ];
  if (platform.desktop) {
    const url = h('input', {
      type: 'text', inputmode: 'url', placeholder: 'https://coax.example.com', value: settings.values.crossplay.url,
      'aria-label': 'Relay address',
      onChange: () => {
        settings.update({ crossplay: { url: url.value.trim() } });
        setTimeout(() => crossplay.client.retry(), 300);
      },
    });
    rows.push(h('div', { class: 'setting' },
      h('div', { class: 'setting-text' }, h('strong', null, 'Relay address'),
        h('span', null, 'The address of the Coax web app that runs your relay. Use the same Navidrome address you use there.')),
      h('div', { class: 'setting-controls' }, url)));
  }
  rows.push(list);
  return card('Devices', ...rows);
}

function downloadsCard(app) {
  const off = app.account.roles?.download === false && h('p', { class: 'setting-note is-warning' },
    'Your Navidrome server has downloads turned off, so nothing can be saved from it. Ask whoever runs it to turn on downloads (ND_ENABLEDOWNLOADS).');

  if (!platform.desktop) {
    return card('Downloads',
      row('Saving music', 'A song downloads as the original file. An album, artist or playlist downloads as a zip. Your browser saves it on this device, in its usual downloads folder. Offline listening is part of the desktop app.'),
      off);
  }

  const set = (changes) => settings.update({ downloads: { ...settings.values.downloads, ...changes } });
  const current = settings.values.downloads;

  const folder = h('span', { class: 'folder-path' }, downloads.state?.directory ?? '');
  downloads.refresh().then(() => { folder.textContent = downloads.state?.directory ?? ''; });
  const change = h('button', {
    class: 'btn',
    onClick: async () => {
      const chosen = await platform.chooseFolder();
      if (!chosen) return;
      await downloads.refresh();
      folder.textContent = downloads.state?.directory ?? chosen;
    },
  }, 'Choose…');

  const help = h('span', null, DOWNLOAD_HELP[current.mode]);
  const rate = h('select', {
    'aria-label': 'Download bitrate',
    onChange: () => set({ bitRate: Number(rate.value) }),
  }, BITRATES.map((value) => h('option', { value: String(value), selected: value === current.bitRate }, `${value} kbps`)));
  rate.hidden = current.mode === 'original';

  const limit = h('select', {
    'aria-label': 'Storage limit',
    onChange: () => set({ limitGb: Number(limit.value) }),
  }, STORAGE_LIMITS.map((value) => h('option', { value: String(value), selected: value === current.limitGb }, value ? `${value} GB` : 'No limit')));

  const pinned = h('button', {
    type: 'button',
    class: 'switch',
    role: 'switch',
    'aria-checked': String(current.keepPinned),
    'aria-label': 'Keep pinned playlists downloaded',
    onClick: () => {
      set({ keepPinned: !settings.values.downloads.keepPinned });
      pinned.setAttribute('aria-checked', String(settings.values.downloads.keepPinned));
    },
  });

  return card('Downloads',
    off,
    h('div', { class: 'setting' },
      h('div', { class: 'setting-text' },
        h('strong', null, 'Folder'), folder,
        h('span', null, 'Changing the folder does not move what is already downloaded.')),
      change),
    h('div', { class: 'setting' },
      h('div', { class: 'setting-text' }, h('strong', null, 'Format'), help),
      h('div', { class: 'setting-controls' },
        choices('Download format', DOWNLOAD_MODES, current.mode, (mode) => {
          help.textContent = DOWNLOAD_HELP[mode];
          rate.hidden = mode === 'original';
          set({ mode });
        }),
        rate)),
    row('Storage limit', 'Downloads stop when this much is used. Raise it, or remove some music, to carry on.', limit),
    row('Keep pinned playlists downloaded', 'Pinned playlists are downloaded and kept up to date while Coax is open.', pinned));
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
  download(`coax-theme-${theme}.json`, JSON.stringify({ coaxTheme: 1, theme, custom }, null, 2), 'application/json');
}

function appearance(extra) {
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
        file)),
    extra);
}

function layout() {
  const { values } = settings;
  return [
    row('Spacing', 'Compact fits more on screen.',
      choices('Spacing', { comfortable: 'Comfortable', compact: 'Compact' }, values.density, (density) => settings.update({ density }))),
    h('div', { class: 'setting desktop-only' },
      h('div', { class: 'setting-text' }, h('strong', null, 'Player bar')),
      choices('Player bar', { bottom: 'Bottom', top: 'Top' }, values.playerBar, (playerBar) => settings.update({ playerBar }))),
    row('Albums and artists', null,
      choices('Albums and artists', { grid: 'Grid', list: 'List' }, values.layout, (value) => settings.update({ layout: value }))),
  ];
}

function switchFor(label, key, extra) {
  const toggle = h('button', {
    type: 'button',
    class: 'switch',
    role: 'switch',
    'aria-checked': String(settings.values[key]),
    'aria-label': label,
    onClick: () => {
      settings.update({ [key]: !settings.values[key] });
      toggle.setAttribute('aria-checked', String(settings.values[key]));
      extra?.();
    },
  });
  return toggle;
}

const seconds = (value) => (value > 0 ? `${value} s` : 'Off');
const decibels = (value) => `${value > 0 ? '+' : ''}${value} dB`;

function crossfadeRow() {
  const label = h('output', { class: 'range-value' }, seconds(settings.values.crossfade));
  const slider = h('input', {
    type: 'range',
    class: 'range',
    min: '0',
    max: String(MAX_CROSSFADE),
    step: '1',
    value: String(settings.values.crossfade),
    'aria-label': 'Crossfade',
    'aria-valuetext': seconds(settings.values.crossfade),
    onInput: () => {
      const value = Number(slider.value);
      label.textContent = seconds(value);
      slider.setAttribute('aria-valuetext', seconds(value));
      fill(slider, value, MAX_CROSSFADE);
      settings.update({ crossfade: value });
    },
  });
  fill(slider, settings.values.crossfade, MAX_CROSSFADE);
  return row('Crossfade', 'Blends the end of one track into the start of the next. Off plays them back to back.',
    h('div', { class: 'setting-controls slider-control' }, slider, label));
}

function replayGainRow() {
  const preamp = h('select', {
    'aria-label': 'ReplayGain preamp',
    onChange: () => settings.update({ replayGainPreamp: Number(preamp.value) }),
  }, Array.from({ length: PREAMP_LIMIT * 2 / 3 + 1 }, (_, i) => -PREAMP_LIMIT + i * 3).map((db) => h('option', {
    value: String(db),
    selected: db === settings.values.replayGainPreamp,
  }, `Preamp ${decibels(db)}`)));
  preamp.hidden = settings.values.replayGain === 'off';
  return row('ReplayGain', 'Evens out loudness between tracks, using the volume tags in your files. Tracks without tags play as they are.',
    h('div', { class: 'setting-controls' },
      choices('ReplayGain', REPLAY_GAIN_MODES, settings.values.replayGain, (mode) => {
        preamp.hidden = mode === 'off';
        settings.update({ replayGain: mode });
      }),
      preamp));
}

function playback() {
  return card('Playback',
    row('Autoplay', 'When the queue runs out, keep going with songs like the last one you played.',
      switchFor('Autoplay', 'autoplay')),
    row('Gapless playback', 'Starts the next track as this one ends, with nothing in between. An MP3 may keep a tiny gap that comes from how it was encoded.',
      switchFor('Gapless playback', 'gapless')),
    crossfadeRow(),
    replayGainRow(),
    row('Visualiser', 'Moving bars behind the full-screen player. Off by default: it uses a little more battery.',
      switchFor('Visualiser', 'visualiser')),
    platform.desktop && row('Track notifications', 'A notification when the track changes while Coax is in the background.',
      switchFor('Track notifications', 'notifications')));
}

function equaliser() {
  const bands = h('div', { class: 'eq-bands' });
  const sliders = [];
  const values = [];
  const preset = h('select', { 'aria-label': 'Equaliser preset' });

  const save = () => settings.update({ eq: { ...settings.values.eq, gains: values.map(Number) } });
  const showPreset = () => {
    const name = presetFor(values.map(Number));
    preset.replaceChildren(...[...Object.keys(EQ_PRESETS), ...(name ? [] : ['Custom'])]
      .map((option) => h('option', { value: option, selected: option === (name ?? 'Custom') }, option)));
  };

  EQ_BANDS.forEach((hz, i) => {
    values[i] = settings.values.eq.gains[i];
    const reading = h('output', null, decibels(values[i]));
    const slider = h('input', {
      type: 'range',
      min: String(-EQ_LIMIT),
      max: String(EQ_LIMIT),
      step: '0.5',
      value: String(values[i]),
      'aria-label': `${hz >= 1000 ? `${hz / 1000} kHz` : `${hz} Hz`}`,
      'aria-valuetext': decibels(values[i]),
      onInput: () => {
        values[i] = Number(slider.value);
        reading.textContent = decibels(values[i]);
        slider.setAttribute('aria-valuetext', decibels(values[i]));
        showPreset();
        save();
      },
      // Double-click puts one band back to flat.
      onDblclick: () => {
        slider.value = '0';
        slider.dispatchEvent(new Event('input'));
      },
    });
    sliders.push([slider, reading]);
    bands.append(h('label', { class: 'eq-band' }, reading, slider, h('span', null, hz >= 1000 ? `${hz / 1000}k` : String(hz))));
  });

  preset.addEventListener('change', () => {
    const gains = EQ_PRESETS[preset.value];
    if (!gains) return;
    gains.forEach((gain, i) => {
      values[i] = gain;
      sliders[i][0].value = String(gain);
      sliders[i][0].setAttribute('aria-valuetext', decibels(gain));
      sliders[i][1].textContent = decibels(gain);
    });
    save();
  });
  showPreset();

  const on = h('button', {
    type: 'button',
    class: 'switch',
    role: 'switch',
    'aria-checked': String(settings.values.eq.on),
    'aria-label': 'Equaliser',
    onClick: () => {
      settings.update({ eq: { ...settings.values.eq, on: !settings.values.eq.on } });
      on.setAttribute('aria-checked', String(settings.values.eq.on));
      bands.classList.toggle('is-off', !settings.values.eq.on);
    },
  });
  bands.classList.toggle('is-off', !settings.values.eq.on);

  return card('Equaliser',
    row('Equaliser', 'Ten bands, up to 12 dB either way. The overall volume is lowered when a band is raised, so it cannot distort.', on),
    row('Preset', '', preset),
    h('div', { class: 'setting stacked' }, bands));
}

const FIXED_KEYS = [
  ['Enter', 'Play the selected track'],
  ['Alt + Up or Down', 'Move a track in the queue or a playlist'],
  ['Delete', 'Remove a track from the queue or a playlist'],
  ['Esc', 'Close a menu, dialog or the full-screen player'],
];

function shortcuts() {
  const mac = platform.os === 'darwin' || /Mac|iPhone|iPad/.test(navigator.platform);
  const rows = h('div', { class: 'shortcut-rows' });
  let capturing = null;

  function draw() {
    replace(rows, ACTIONS.map(({ id, label }) => {
      const combo = settings.values.shortcuts[id] ?? DEFAULT_KEYS[id];
      const key = h('button', {
        type: 'button', class: 'btn shortcut-key', 'aria-label': `Shortcut for ${label}`,
        onClick: () => capture(id, key),
      }, showCombo(combo, mac));
      return h('div', { class: 'setting' },
        h('div', { class: 'setting-text' }, h('strong', null, label)),
        h('div', { class: 'setting-controls' }, key,
          settings.values.shortcuts[id] && h('button', { class: 'btn', onClick: () => change(id, undefined) }, 'Reset')));
    }));
  }

  function change(id, combo) {
    const next = { ...settings.values.shortcuts };
    if (combo === undefined) delete next[id];
    else next[id] = combo;
    // One key, one job: whoever had it loses it.
    if (combo !== undefined) {
      for (const other of ACTIONS) {
        if (other.id !== id && (next[other.id] ?? DEFAULT_KEYS[other.id]) === combo) {
          const taken = ACTIONS.find((a) => a.id === other.id);
          next[other.id] = 'None';
          toast(`${showCombo(combo, mac)} no longer ${taken.label.toLowerCase()}.`);
        }
      }
    }
    settings.update({ shortcuts: next });
    draw();
  }

  function capture(id, button) {
    capturing?.();
    button.textContent = 'Press keys…';
    button.classList.add('is-capturing');
    const stop = () => {
      removeEventListener('keydown', onKey, true);
      capturing = null;
      draw();
    };
    const onKey = (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') return stop();
      const combo = comboOf(event);
      if (!combo) return undefined;
      stop();
      return change(id, combo);
    };
    addEventListener('keydown', onKey, true);
    capturing = stop;
  }

  draw();
  return card('Shortcuts',
    rows,
    h('dl', { class: 'shortcuts' }, FIXED_KEYS.map(([keys, does]) => [h('dt', null, h('kbd', null, keys)), h('dd', null, does)])),
    h('p', { class: 'setting-note' }, 'Your keyboard’s media keys work too.'));
}

/** Settings and pins as a file. There are no passwords or keys in either. */
function backup(app) {
  const file = h('input', {
    type: 'file',
    accept: 'application/json,.json',
    class: 'visually-hidden',
    tabindex: '-1',
    onChange: async () => {
      try {
        const data = JSON.parse(await file.files[0].text());
        if (data.coaxSettings !== 1) throw new Error('not settings');
        settings.update(sanitizeSettings(data.settings));
        pins.update(() => sanitizePins(data.pins));
        toast('Settings imported.');
        app.refresh();
      } catch {
        toast('That file is not a Coax settings export.', { error: true });
      }
      file.value = '';
    },
  });
  const save = () => download(
    'coax-settings.json',
    JSON.stringify({ coaxSettings: 1, settings: settings.values, pins: pins.items }, null, 2),
    'application/json',
  );
  return card('Your settings',
    row('Export and import', 'Everything on this page and your pinned playlists. Passwords are never included.',
      h('div', { class: 'setting-controls' },
        h('button', { class: 'btn', onClick: save }, 'Export'),
        h('button', { class: 'btn', onClick: () => file.click() }, 'Import'),
        file)));
}

export function settingsView(app, el) {
  const { account } = app;
  const signOut = (everywhere) => () => app.signOut(everywhere);
  let version = null;
  const about = h('span', null, `Navidrome ${account.server.version}`);
  api.config().then((config) => {
    version = config.version;
    about.textContent = `Coax ${version}${platform.desktop ? ' desktop' : ''} · Navidrome ${account.server.version}`;
  }, () => {});

  el.append(viewHead('Settings'), h('div', { class: 'view-pad settings' },
    card('Server',
      row(account.username, account.server.url,
        h('div', { class: 'setting-controls' },
          h('button', { class: 'btn', onClick: signOut(false) }, 'Log out'),
          h('button', { class: 'btn', onClick: signOut(true) }, 'Log out all devices')))),
    playback(),
    equaliser(),
    streaming(),
    downloadsCard(app),
    devicesCard(app),
    appearance(layout()),
    shortcuts(),
    backup(app),
    card('About', h('p', { class: 'setting-note' }, about))));
}
