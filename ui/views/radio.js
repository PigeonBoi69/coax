import { api } from '../data/client.js';
import { icon } from '../components/icons.js';
import { report } from '../components/toast.js';
import { h, replace } from '../lib/dom.js';
import { notice, viewHead } from './shared.js';

/** A station as the player sees it: one endless "song". */
export const stationSong = (station) => ({
  id: `radio:${station.id}`,
  title: station.name,
  artist: 'Internet radio',
  album: 'Internet radio',
  duration: 0,
  suffix: 'mp3',
  contentType: 'audio/mpeg',
  radio: true,
});

export async function radio(app, el) {
  const list = h('div', { class: 'view-pad' });
  el.append(viewHead('Radio'), list);
  const body = await api.get('getInternetRadioStations');
  const stations = body.internetRadioStations?.internetRadioStation ?? [];
  if (!stations.length) {
    replace(list, notice('No radio stations', 'Add stations in Navidrome (internet radio, under the admin menu) and they will show up here.'));
    return;
  }
  replace(list, h('ul', { class: 'station-list' }, stations.map((station) => h('li', null,
    h('button', {
      class: 'btn btn-primary', 'aria-label': `Play ${station.name}`,
      onClick: () => app.player.playSongs([stationSong(station)]),
    }, icon('play')),
    h('div', { class: 'media-text' }, h('strong', null, station.name), h('span', { class: 'faint' }, station.homePageUrl ?? '')),
    station.homePageUrl && /^https?:\/\//.test(station.homePageUrl)
      ? h('a', { class: 'btn', href: station.homePageUrl, target: '_blank', rel: 'noopener noreferrer' }, 'Website') : null))));
  report(Promise.resolve());
}
