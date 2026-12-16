import { limits } from './event.js';

const disallowed = /[^\p{L}\p{M}\p{N}\p{P}\p{S} \u200c\u200d]/u;

export function validateName(value) {
  const name = typeof value === 'string' ? value.normalize('NFC').trim().replace(/\s+/gu, ' ') : '';
  if (!name) return { error: 'Enter your name to continue.' };
  if (Array.from(name).length > limits.name) return { error: 'Use ' + limits.name + ' characters or fewer.' };
  if (!/\p{L}/u.test(name) || disallowed.test(name)) return { error: 'Enter a name using letters and standard punctuation.' };
  return { name };
}

export function validCaptureId(value) {
  return typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
}
