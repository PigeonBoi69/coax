// A small set of line icons drawn on a 24-unit grid. Shapes marked `solid` are
// filled rather than stroked.

const ICONS = {
  home: 'M4 11 12 4l8 7M6 9.5V20h4v-6h4v6h4V9.5',
  albums: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zm0 6.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z',
  artists: 'M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM4.5 20c.8-3.8 3.8-5.5 7.5-5.5s6.7 1.7 7.5 5.5',
  tracks: 'M9 18V5.5l11-2V16M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0zm11-2a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
  genres: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  heart: 'M12 20S3.5 15 3.5 8.9A4.4 4.4 0 0 1 12 7.3a4.4 4.4 0 0 1 8.5 1.6C20.5 15 12 20 12 20z',
  star: 'm12 3.5 2.6 5.4 5.9.8-4.3 4.1 1.1 5.8-5.3-2.8-5.3 2.8 1.1-5.8L3.500 9.7l5.9-.8z',
  queue: 'M4 6h16M4 12h10M4 18h10M17 11v8l5-4z',
  volume: 'M4 9.5h3.5L12 5.5v13l-4.5-4H4zM15.5 9a4 4 0 0 1 0 6M18 6.500a7.500 7.500 0 0 1 0 11',
  muted: 'M4 9.5h3.5L12 5.5v13l-4.5-4H4zm12 0 5 5m0-5-5 5',
  shuffle: 'M3 7h3c5 0 7 10 12 10h3M3 17h3c1.7 0 3-1.100 4.100-2.700M14 9.700C15.100 8.100 16.300 7 18 7h3M18.500 4.500 21 7l-2.500 2.500M18.500 14.500 21 17l-2.500 2.500',
  repeat: 'M4 12V9.500A2.500 2.500 0 0 1 6.500 7H19M16.500 4.500 19 7l-2.500 2.500M20 12v2.500a2.500 2.500 0 0 1-2.500 2.500H5M7.500 19.500 5 17l2.500-2.500',
  more: { solid: 'M6 12a1.600 1.600 0 1 1-3.200 0A1.600 1.600 0 0 1 6 12zm7.600 0a1.600 1.600 0 1 1-3.200 0 1.600 1.600 0 0 1 3.200 0zm7.600 0a1.600 1.600 0 1 1-3.200 0 1.600 1.600 0 0 1 3.200 0z' },
  close: 'M6 6l12 12M18 6 6 18',
  settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5v5M9 14.5v5',
  expand: 'M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7',
  down: 'M6 9l6 6 6-6',
  chevron: 'M9 6l6 6-6 6',
  chevronLeft: 'M15 6l-6 6 6 6',
  up: 'M6 15l6-6 6 6',
  search: 'M10.5 4a6.500 6.500 0 1 0 0 13 6.500 6.500 0 0 0 0-13zM15.500 15.500 20 20',
  playlist: 'M4 6h16M4 11h16M4 16h8M17 14v6M14 17h6',
  pin: 'M9 4h6l-1 5 3 4H7l3-4zM12 13v7',
  edit: 'M4 20l1-4L16 5l3 3L8 19zM14 7l3 3',
  lock: 'M6 11h12v9H6zM8.500 11V8a3.500 3.500 0 0 1 7 0v3',
  globe: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18',
  download: 'M12 4v11m-4.500-4.500L12 15l4.500-4.500M5 20h14',
  check: 'm5 12.500 4.500 4.500L19 7',
  offline: 'M3.500 3.500l17 17M8.500 8.800A9 9 0 0 0 3.500 12M5.800 12.600a6 6 0 0 1 3.200-2.200M15 10.600a6 6 0 0 1 3.200 2M12 18.200h.01M16.800 7.200A9 9 0 0 1 20.500 12',
  devices: 'M3 5h13v9H3zM6.500 18h6.500M9.500 14v4M18 9h3v10h-3z',
  monitor: 'M3 5h18v11H3zM8 20h8M12 16v4',
  phone: 'M8 3h8v18H8zM11 18h2',
  radio: 'M5 8h14a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1zM8 8l9-4M8 14a2 2 0 1 0 4 0 2 2 0 0 0-4 0zM15 13h2M15 16h2',
  party: 'M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM3 19c0-3 2.700-5 6-5s6 2 6 5M16.500 11a2.500 2.500 0 1 0 0-5M17.500 14c2 .4 3.500 1.900 3.500 5',
  moon: 'M20 14.500A8 8 0 0 1 9.500 4 8 8 0 1 0 20 14.500z',
  lyrics: 'M5 5h14v10H9l-4 4zM8.500 9h7M8.500 12h4',
  stats: 'M5 20V11M12 20V4M19 20v-6',
  upload: 'M12 15V4M7.500 8.500 12 4l4.500 4.500M5 20h14',
  folder: 'M4 6h5l2 2.500h9V19H4z',
  save: 'M5 4h11l3 3v13H5zM8 4v5h7V4M8 20v-6h8v6',
  logout: 'M10 4H5v16h5M15 8l4 4-4 4m4-4H9',
  trash: 'M5 7h14M10 7V4.500h4V7M7 7l1 13h8l1-13',
  disc: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zm0 8a1 1 0 1 0 0 2 1 1 0 0 0 0-2z',
  playNext: 'M4 6h16M4 12h9M4 18h9M17 12v8l5-4z',
  plus: 'M12 5v14M5 12h14',
  spinner: 'M12 3a9 9 0 1 0 9 9',
  play: { solid: 'M7.500 4.800v14.400L19 12z' },
  pause: { solid: 'M7 5h3.600v14H7zm6.400 0H17v14h-3.600z' },
  prev: { solid: 'M6 5h2.400v14H6zm13 0v14L9.500 12z' },
  next: { solid: 'M15.600 5H18v14h-2.400zM5 5l9.500 7L5 19z' },
};

const SVG = 'http://www.w3.org/2000/svg';

export function icon(name) {
  const shape = ICONS[name];
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG, 'path');
  if (shape.solid) {
    path.setAttribute('d', shape.solid);
    path.setAttribute('fill', 'currentColor');
  } else {
    path.setAttribute('d', shape);
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '1.7');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
  }
  svg.append(path);
  return svg;
}
