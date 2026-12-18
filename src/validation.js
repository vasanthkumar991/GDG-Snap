import { limits } from './config.js';
import { loadImage } from './canvas.js';

export async function inspectPhoto(file) {
  if (!file.size || file.size > limits.sourceBytes) throw new Error('Choose a photo smaller than 25 MB.');
  const header = new Uint8Array(await file.slice(0, 32).arrayBuffer());
  const ascii = new TextDecoder('latin1').decode(header);
  const accepted = (header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff)
    || (header[0] === 137 && ascii.slice(1, 4) === 'PNG')
    || (ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP')
    || (ascii.slice(4, 8) === 'ftyp' && /avif|heic|heix|mif1/.test(ascii.slice(8)));
  if (!accepted) throw new Error('Choose a JPEG, PNG, WebP, AVIF, or HEIC photo.');
  const url = URL.createObjectURL(file);
  try {
    const image = await loadImage(url);
    if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth * image.naturalHeight > 64_000_000) {
      throw new Error('This photo is too large to decode safely.');
    }
    return { url, image };
  } catch {
    URL.revokeObjectURL(url);
    throw new Error('This photo could not be opened. Try another photo, preferably a JPEG or PNG.');
  }
}

