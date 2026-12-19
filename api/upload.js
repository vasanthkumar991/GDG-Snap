import { createHash } from 'node:crypto';
import { limits } from '../shared/event.js';
import { validCaptureId, validateName } from '../shared/validation.js';
import { createDriveStore, driveConfigured, driveError } from '../server/drive.js';
import { methodNotAllowed, readBinary, RequestError, requireSameOrigin, sendJson } from '../server/http.js';
import { validPng } from '../server/png.js';

function uploadMetadata(headers) {
  if (headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'image/png' ||
      (headers['content-encoding'] && headers['content-encoding'] !== 'identity')) {
    throw new RequestError(415, 'type', 'Upload a binary PNG from the photo booth.');
  }
  if (headers['x-photo-consent'] !== 'yes') {
    throw new RequestError(400, 'consent', 'Consent is required to save a copy to the event collection.');
  }
  const captureId = headers['x-capture-id'];
  if (!validCaptureId(captureId)) throw new RequestError(400, 'capture_id', 'The capture identifier is invalid.');

  const rawName = headers['x-participant-name'];
  let decodedName;
  try {
    if (typeof rawName === 'string' && rawName.length <= limits.name * 12) decodedName = decodeURIComponent(rawName);
  } catch {
    throw new RequestError(400, 'name', 'Enter a valid participant name.');
  }
  const { name, error } = validateName(decodedName);
  if (error) throw new RequestError(400, 'name', error);
  return { captureId, name };
}

export function createUploadHandler(env, store = createDriveStore(env)) {
  const inFlight = new Map();
  return async function upload(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
    try {
      requireSameOrigin(req, env.VERCEL_ENV);
      const { captureId, name } = uploadMetadata(req.headers);
      const deployed = env.VERCEL_ENV && env.VERCEL_ENV !== 'development';
      if (!driveConfigured(env) || (deployed && env.UPLOAD_RATE_LIMIT_READY !== '1')) {
        throw new RequestError(503, 'configuration_required', 'The event collection requires organizer setup. You can still save your PNG.');
      }

      const png = await readBinary(req, limits.uploadBytes);
      if (!(await validPng(png))) throw new RequestError(422, 'png', 'The upload is not a supported PNG.');
      const fingerprint = createHash('sha256').update(name).update('\0').update(png).digest('hex');

      const active = inFlight.get(captureId);
      if (active) {
        if (active.fingerprint !== fingerprint) throw new RequestError(409, 'capture_in_use', 'This capture identifier is already in use.');
        const { fileId } = await active.pending;
        return sendJson(res, 200, { status: 'uploaded', fileId });
      }
      const pending = Promise.resolve().then(() => store({ captureId, fingerprint, name, png }));
      inFlight.set(captureId, { fingerprint, pending });
      try {
        const { fileId, duplicate } = await pending;
        return sendJson(res, duplicate ? 200 : 201, { status: 'uploaded', fileId });
      } finally {
        inFlight.delete(captureId);
      }
    } catch (error) {
  const googleError = error.response?.data?.error;

  console.error('[GDG_UPLOAD_ERROR]', {
    status: error.response?.status,
    code: error.code,
    googleError: typeof googleError === 'string'
      ? googleError
      : googleError?.status,
    reason: googleError?.errors?.[0]?.reason,
    driveConfigured: driveConfigured(env),
    rateLimitReady: env.UPLOAD_RATE_LIMIT_READY === '1',
    environment: env.VERCEL_ENV
  });

  const failure = driveError(error);

  return sendJson(res, failure.status, {
    status: failure.code === 'configuration_required'
      ? 'configuration_required'
      : 'failed',
    code: failure.code,
    message: failure.message,
    retryable: failure.retryable,
  });
}
  };
}

export default createUploadHandler(process.env);
