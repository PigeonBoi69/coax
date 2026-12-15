const $ = (id) => document.getElementById(id);
const bridge = globalThis.coaxMini;

for (const [id, command] of [['previous', 'previous'], ['toggle', 'play-pause'], ['next', 'next'], ['main', 'show-main'], ['close', 'close-mini']]) {
  $(id).addEventListener('click', () => bridge?.command(command));
}

bridge?.onState((state) => {
  $('title').textContent = state.hasSong ? state.title : 'Nothing playing';
  $('artist').textContent = state.artist;
  $('art').style.backgroundImage = state.art ? `url("${state.art}")` : '';
  const toggle = $('toggle');
  toggle.dataset.state = state.playing ? 'playing' : 'paused';
  toggle.setAttribute('aria-label', state.playing ? 'Pause' : 'Play');
  $('fill').style.width = state.duration ? `${Math.min(100, (state.position / state.duration) * 100)}%` : '0';
});
