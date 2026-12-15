// The guest page. It can search, add a song, and nothing else.

const token = location.pathname.split('/')[2];
const base = `/party/${encodeURIComponent(token)}/api`;
const $ = (id) => document.getElementById(id);
const status = $('status');
const results = $('results');
const nameField = $('name');
let lastQuery = '';
let timer = 0;
let toastTimer = 0;

nameField.value = localStorage.getItem('coax.guest') ?? '';
const showName = () => { $('whoname').textContent = nameField.value ? `· ${nameField.value}` : ''; };
showName();
nameField.addEventListener('input', () => {
  localStorage.setItem('coax.guest', nameField.value);
  showName();
});

function toast(message) {
  const el = $('toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3500);
}

function ended(message) {
  document.body.classList.add('ended');
  document.querySelector('main').innerHTML = '';
  const h = document.createElement('h1');
  h.textContent = 'This party is over';
  const p = document.createElement('p');
  p.className = 'lede';
  p.textContent = message;
  document.querySelector('main').append(h, p);
}

async function call(path, options) {
  const response = await fetch(`${base}${path}`, { ...options, headers: { 'x-coax': '1', 'content-type': 'application/json' }, cache: 'no-store' });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(body.error?.message ?? 'Something went wrong.');
    error.status = response.status;
    error.code = body.error?.code;
    throw error;
  }
  return body;
}

function row(song) {
  const li = document.createElement('li');
  const art = document.createElement('div');
  art.className = 'art';
  if (song.coverArt) art.style.backgroundImage = `url("${base}/art/${encodeURIComponent(song.coverArt)}")`;
  const text = document.createElement('div');
  text.className = 'text';
  const title = document.createElement('strong');
  title.textContent = song.title;
  const by = document.createElement('span');
  by.textContent = [song.artist, song.album].filter(Boolean).join(' · ');
  text.append(title, by);
  const add = document.createElement('button');
  add.type = 'button';
  add.textContent = 'Add';
  add.setAttribute('aria-label', `Add ${song.title}`);
  add.addEventListener('click', async () => {
    add.disabled = true;
    try {
      await call('/add', { method: 'POST', body: JSON.stringify({ id: song.id, name: nameField.value }) });
      add.textContent = 'Added';
      toast(`Added “${song.title}”.`);
    } catch (error) {
      if (error.code === 'no-party') return ended('The host has ended it.');
      add.disabled = false;
      toast(error.message);
    }
  });
  li.append(art, text, add);
  return li;
}

async function search() {
  const query = $('q').value.trim();
  if (query === lastQuery) return;
  lastQuery = query;
  if (query.length < 2) {
    results.replaceChildren();
    status.textContent = '';
    return;
  }
  status.textContent = 'Searching…';
  try {
    const { songs } = await call(`/search?q=${encodeURIComponent(query)}`);
    if (query !== lastQuery) return;
    results.replaceChildren(...songs.map(row));
    status.textContent = songs.length ? '' : 'Nothing found. Try another spelling.';
  } catch (error) {
    if (error.code === 'no-party') return ended('The host has ended it, or the link has expired.');
    status.textContent = error.message;
  }
}

$('q').addEventListener('input', () => {
  clearTimeout(timer);
  timer = setTimeout(search, 300);
});
$('search').addEventListener('submit', (event) => {
  event.preventDefault();
  clearTimeout(timer);
  search();
});

call('/state').then((state) => {
  $('title').textContent = state.name;
  document.title = state.name;
}, (error) => {
  if (error.code === 'not-local') ended(error.message);
  else ended('The link is not right, or the host has ended it.');
});
