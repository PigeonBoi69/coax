// Small modal questions, built on <dialog> so focus and Escape work as expected.

import { h } from '../lib/dom.js';

let current = null;

/**
 * Shows a dialog and resolves with whatever `body` passes to `done`, or null if
 * it is dismissed.
 */
function open(title, body) {
  current?.close();
  return new Promise((resolve) => {
    let result = null;
    const done = (value) => {
      result = value;
      element.close();
    };
    const element = h('dialog', {
      class: 'dialog',
      'aria-label': title,
      // A click on the dimmed surround lands on the dialog element itself.
      onClick: (event) => event.target === element && done(null),
    });
    element.append(h('div', { class: 'dialog-body' }, h('h2', null, title), body(done)));
    element.addEventListener('close', () => {
      removeEventListener('hashchange', dismiss);
      element.remove();
      if (current === element) current = null;
      resolve(result);
    });
    const dismiss = () => element.close();
    addEventListener('hashchange', dismiss);
    current = element;
    document.body.append(element);
    element.showModal();
  });
}

const buttons = (...children) => h('div', { class: 'dialog-buttons' }, ...children);
const cancel = (done, label = 'Cancel') => h('button', { class: 'btn', type: 'button', onClick: () => done(null) }, label);

/** One line of text. Resolves with it, or null. */
export function ask({ title, label, value = '', confirm = 'Save' }) {
  return open(title, (done) => {
    const input = h('input', { type: 'text', value, required: true, maxlength: '200', 'aria-label': label, autocomplete: 'off' });
    setTimeout(() => input.select());
    return h('form', {
      onSubmit: (event) => {
        event.preventDefault();
        if (input.value.trim()) done(input.value.trim());
      },
    },
    h('label', { class: 'field' }, label, input),
    buttons(cancel(done), h('button', { class: 'btn btn-primary', type: 'submit' }, confirm)));
  });
}

export async function confirm({ title, text, confirm: label }) {
  const answer = await open(title, (done) => [
    h('p', null, text),
    buttons(cancel(done), h('button', { class: 'btn btn-primary', type: 'button', onClick: () => done(true) }, label)),
  ]);
  return answer === true;
}

/** A list to pick from. `choices` are {value, label, note}. */
export function choose({ title, choices, empty }) {
  return open(title, (done) => {
    const list = h('div', { class: 'dialog-list' });
    const draw = (filter = '') => {
      const wanted = filter.toLowerCase();
      list.replaceChildren(...choices
        .filter((choice) => choice.keep || choice.label.toLowerCase().includes(wanted))
        .map((choice) => h('button', { type: 'button', onClick: () => done(choice.value) },
          h('span', { class: 'truncate' }, choice.label),
          choice.note && h('small', null, choice.note))));
    };
    draw();
    return [
      choices.length > 8 && h('input', {
        type: 'search', placeholder: 'Filter', 'aria-label': 'Filter', onInput: (event) => draw(event.target.value),
      }),
      list,
      empty && !choices.length && h('p', null, empty),
      buttons(cancel(done)),
    ];
  });
}

/** Something to read, such as what an import could not find. */
export function inform({ title, text, items = [] }) {
  return open(title, (done) => [
    h('p', null, text),
    items.length > 0 && h('ul', { class: 'dialog-items' }, items.map((item) => h('li', null, item))),
    buttons(h('button', { class: 'btn btn-primary', type: 'button', onClick: () => done(true) }, 'Close')),
  ]);
}
