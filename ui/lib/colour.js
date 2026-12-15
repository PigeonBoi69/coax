// Colour from content: a tint taken from cover art, and a stable accent for
// things that have no artwork.

/** The same name always gets the same one of the theme's six colours. */
export function toneFor(name = '') {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.codePointAt(0)) >>> 0;
  return `var(--c${(hash % 6) + 1})`;
}

/** The most vivid common colour in RGBA pixel data, as `rgb(r g b)`. */
export function vividColour(pixels) {
  const buckets = new Map();
  for (let i = 0; i < pixels.length; i += 4) {
    const [r, g, b] = [pixels[i], pixels[i + 1], pixels[i + 2]];
    const high = Math.max(r, g, b);
    const low = Math.min(r, g, b);
    // Near-black, near-white and grey tell us nothing about a cover.
    if (high < 50 || low > 225 || high - low < 35) continue;
    const key = `${r >> 5},${g >> 5},${b >> 5}`;
    const bucket = buckets.get(key) ?? { weight: 0, count: 0, r: 0, g: 0, b: 0 };
    bucket.weight += (high - low) / 255;
    bucket.count += 1;
    bucket.r += r;
    bucket.g += g;
    bucket.b += b;
    buckets.set(key, bucket);
  }
  let best = null;
  for (const bucket of buckets.values()) if (!best || bucket.weight > best.weight) best = bucket;
  if (!best) return null;
  return `rgb(${['r', 'g', 'b'].map((c) => Math.round(best[c] / best.count)).join(' ')})`;
}

/** Sets --art on `target` from the artwork inside `cover`, once it has loaded. */
export function tintFromArt(target, cover) {
  target.style.removeProperty('--art');
  const image = cover.querySelector('img');
  if (!image) return;
  const apply = () => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 24;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(image, 0, 0, 24, 24);
    const colour = vividColour(context.getImageData(0, 0, 24, 24).data);
    if (colour) target.style.setProperty('--art', colour);
  };
  if (image.complete && image.naturalWidth) apply();
  else image.addEventListener('load', apply, { once: true });
}
