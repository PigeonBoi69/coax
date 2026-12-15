import { api } from '../data/client.js';
import { h, replace } from '../lib/dom.js';

export function login(root, { serverLocked, message, onSignedIn }) {
  let useKey = false;

  const field = (label, props) => {
    const input = h('input', props);
    const row = h('label', { class: 'field' }, label, input);
    return { row, input };
  };
  const server = field('Server address', {
    name: 'server', type: 'text', inputmode: 'url', autocomplete: 'url',
    placeholder: 'https://music.example.org', autocapitalize: 'none', spellcheck: 'false',
  });
  const username = field('Username', { name: 'username', autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false' });
  const password = field('Password', { name: 'password', type: 'password', autocomplete: 'current-password' });
  const apiKey = field('API key', { name: 'apiKey', type: 'password', autocomplete: 'off', placeholder: 'nds_…' });

  const error = h('div', { class: 'login-error', role: 'alert' }, message ?? '');
  const submit = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Log in');
  const swap = h('button', { class: 'link-btn', type: 'button', onClick: () => { useKey = !useKey; arrange(); } });

  function arrange() {
    server.row.hidden = serverLocked;
    username.row.hidden = password.row.hidden = useKey;
    apiKey.row.hidden = !useKey;
    server.input.required = !serverLocked;
    username.input.required = password.input.required = !useKey;
    apiKey.input.required = useKey;
    swap.textContent = useKey ? 'Use a password instead' : 'Use an API key instead';
    error.textContent = '';
  }
  arrange();
  error.textContent = message ?? '';

  const form = h('form', {
    class: 'login-card',
    onSubmit: async (event) => {
      event.preventDefault();
      error.textContent = '';
      submit.disabled = true;
      submit.textContent = 'Logging in…';
      try {
        const account = await api.login({
          server: serverLocked ? undefined : server.input.value,
          ...(useKey
            ? { apiKey: apiKey.input.value }
            : { username: username.input.value, password: password.input.value }),
        });
        onSignedIn(account);
      } catch (failure) {
        error.textContent = failure.message;
        submit.disabled = false;
        submit.textContent = 'Log in';
      }
    },
  },
  h('div', { class: 'brand' }, h('img', { src: 'icon.svg', alt: '' }), h('span', null, 'Coax')),
  h('p', null, 'Log in with your Navidrome account.'),
  server.row, username.row, password.row, apiKey.row, error, submit, swap);

  replace(root, h('main', { class: 'login' }, form));
  (serverLocked ? username.input : server.input).focus();
}
