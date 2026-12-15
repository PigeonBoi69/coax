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
