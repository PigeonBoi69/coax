// Command palette (Ctrl or Cmd + K): type to find anything Coax can do.

import { h, replace } from '../lib/dom.js';

/** Matches every word of the query somewhere in the label, best matches first. */
export function rank(commands, query) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return commands;
  const scored = [];
  for (const command of commands) {
    const label = command.label.toLowerCase();
    if (!words.every((word) => label.includes(word))) continue;
    const first = label.indexOf(words[0]);
    scored.push({ command, score: (first === 0 ? 0 : label.includes(` ${words[0]}`) ? 1 : 2) });
  }
  return scored.sort((a, b) => a.score - b.score).map((entry) => entry.command);
}

export function palette({ commands, onSearch }) {
  const input = h('input', {
    type: 'text', class: 'palette-input', placeholder: 'Type a command, or search your music', 'aria-label': 'Command palette',
    autocomplete: 'off', spellcheck: false,
  });
  const list = h('ul', { class: 'palette-list', role: 'listbox' });
  const element = h('div', { class: 'palette', hidden: true, role: 'dialog', 'aria-label': 'Command palette' },
    h('div', { class: 'palette-box' }, input, list));
  let shown = [];
  let at = 0;

  function draw() {
    const found = rank(commands(), input.value.trim());
    shown = input.value.trim()
      ? [...found.slice(0, 8), { label: `Search for “${input.value.trim()}”`, run: () => onSearch(input.value.trim()), hint: 'Library' }]
      : found.slice(0, 10);
    at = Math.min(at, shown.length - 1);
    replace(list, shown.map((command, index) => h('li', {
      role: 'option', class: index === at ? 'is-active' : '', 'aria-selected': String(index === at),
      onMousedown: (event) => {
        event.preventDefault();
        run(command);
      },
    }, h('span', null, command.label), command.hint && h('kbd', null, command.hint))));
  }

  function run(command) {
    close();
    command?.run();
  }

  function open() {
    element.hidden = false;
    input.value = '';
    at = 0;
    draw();
    input.focus();
  }

  function close() {
    element.hidden = true;
  }

  input.addEventListener('input', () => {
    at = 0;
    draw();
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      at = (at + (event.key === 'ArrowDown' ? 1 : -1) + shown.length) % Math.max(shown.length, 1);
      draw();
    } else if (event.key === 'Enter') {
      run(shown[at]);
    } else if (event.key === 'Escape') {
      close();
    } else {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  });
  element.addEventListener('mousedown', (event) => {
    if (event.target === element) close();
  });

  return { element, open, close, get isOpen() { return !element.hidden; } };
}
