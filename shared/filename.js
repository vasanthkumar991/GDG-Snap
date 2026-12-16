import { event } from './event.js';

export function photoFilename(name, captureId, date = new Date()) {
  const safeName = Array.from(name.replace(/[^\p{L}\p{M}\p{N}]+/gu, '_').replace(/^_+|_+$/g, '')).slice(0, 44).join('');
  const timestamp = date.toISOString().replace(/[:.]/g, '-');
  return ['GDG', event.year, safeName || 'Participant', timestamp, captureId].join('_') + '.png';
}
