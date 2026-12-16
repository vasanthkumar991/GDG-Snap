import { limits } from './config.js';

export const maxUploadAttempts = 5;
export const maxAutomaticAttempts = 3;

function uploadError(message, retryable = false, wait = 0) {
  return Object.assign(new Error(message), { retryable, wait });
}

export function abortableDelay(milliseconds, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, milliseconds);

    function abort() {
      clearTimeout(timer);
      reject(signal.reason);
    }

    signal.addEventListener('abort', abort, { once: true });
  });
}

function retryDelay(header) {
  if (!header) return 0;
  const seconds = Number(header);
  return Math.max(0, Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now()) || 0;
}

export async function uploadPhoto(photo, name, consent, signal) {
  if (!consent) throw uploadError('You did not choose to save a copy.');
  if (photo.blob.size > limits.uploadBytes) {
    throw uploadError('This PNG is too large for the event collection. Your full-size PNG is still available on this device.');
  }

  const request = new AbortController();
  const stop = () => request.abort(signal.reason);
  signal.throwIfAborted();
  signal.addEventListener('abort', stop, { once: true });
  const timeout = setTimeout(() => request.abort(), 68000);

  try {
    let response;
    try {
      response = await fetch('/api/upload', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'image/png',
          'X-Participant-Name': encodeURIComponent(name),
          'X-Capture-Id': photo.id,
          'X-Photo-Consent': 'yes',
        },
        body: photo.blob,
        signal: request.signal,
      });
    } catch {
      signal.throwIfAborted();
      throw uploadError('Could not reach the event collection. Check your connection and try again.', true);
    }

    const data = await response.json().catch(() => null);
    if (response.ok && data?.status === 'uploaded' && typeof data.fileId === 'string' && data.fileId) return data.fileId;
    signal.throwIfAborted();

    const wait = retryDelay(response.headers.get('Retry-After'));
    if (response.status === 429) {
      throw uploadError('The event collection is receiving too many requests. Wait a moment and try again.', true, wait || 60000);
    }
    if (response.status === 413) throw uploadError('This PNG exceeds the event collection upload limit. You can still save the full-size PNG.');
    if ([404, 405].includes(response.status) || data?.code === 'configuration_required') {
      throw uploadError('The event collection requires organizer setup. You can still save your PNG.');
    }
    const retryable = data?.retryable ?? (response.status >= 500 || response.status === 408 || response.ok);
    throw uploadError(data?.message ?? 'The event collection could not save your photo.', retryable, wait);
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', stop);
  }
}
