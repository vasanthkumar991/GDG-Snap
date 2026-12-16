import { Readable } from 'node:stream';
import { photoFilename } from '../shared/filename.js';
import { RequestError } from './http.js';

const configMessage = 'The event collection requires organizer setup. You can still save your PNG.';
const options = { timeout: 15000, retry: false };
const folderMimeType = 'application/vnd.google-apps.folder';

export function driveConfigured(env) {
  return Boolean(env.GOOGLE_CLIENT_ID?.trim() && env.GOOGLE_CLIENT_SECRET?.trim() &&
    env.GOOGLE_REFRESH_TOKEN?.trim() && /^[\w-]{1,150}$/.test(env.GOOGLE_DRIVE_FOLDER_ID ?? ''));
}

export function driveError(error) {
  if (error instanceof RequestError) return error;
  const payload = error.response?.data?.error;
  const reason = payload?.errors?.[0]?.reason;
  const status = error.response?.status;
  if (reason === 'storageQuotaExceeded') {
    return new RequestError(503, 'storage', 'The event collection is out of storage. You can still save your PNG.');
  }
  if ([429, 408].includes(status) || status >= 500 || ['userRateLimitExceeded', 'rateLimitExceeded', 'backendError'].includes(reason) ||
      !status && ['ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN', 'ENETUNREACH', 'ECONNREFUSED'].includes(error.code) ||
      error.name === 'TimeoutError' || error.name === 'AbortError') {
    return new RequestError(503, 'drive_temporary', 'The event collection is temporarily unavailable. Please try again.', true);
  }
  if ([401, 403, 404].includes(status) || ['invalid_grant', 'invalid_client'].includes(payload)) {
    return new RequestError(503, 'configuration_required', configMessage);
  }
  return new RequestError(502, 'drive_error', 'The event collection could not save your photo. You can still save your PNG.');
}

export function createDriveStore(env) {
  let connection;

  async function connect() {
    // Import Drive v3 alone so the function bundle does not include every Google API.
    const { auth, drive } = await import('googleapis/build/src/apis/drive/index.js');
    const credentials = new auth.OAuth2(env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET);
    credentials.setCredentials({ refresh_token: env.GOOGLE_REFRESH_TOKEN });
    const client = drive({ version: 'v3', auth: credentials });
    const folderId = env.GOOGLE_DRIVE_FOLDER_ID;
    const { data: folder } = await client.files.get({
      fileId: folderId,
      supportsAllDrives: true,
      fields: 'mimeType,trashed,driveId,capabilities(canAddChildren)',
    }, options);
    if (folder.mimeType !== folderMimeType || folder.trashed || !folder.capabilities?.canAddChildren) {
      throw new RequestError(503, 'configuration_required', configMessage);
    }
    return { client, folderId, driveId: folder.driveId };
  }

  return async function storePhoto({ captureId, fingerprint, name, png }) {
    connection ??= connect().catch(error => {
      connection = null;
      throw error;
    });
    const { client, folderId, driveId } = await connection;
    const query = [
      "'" + folderId + "' in parents",
      'trashed = false',
      "appProperties has { key='captureId' and value='" + captureId + "' }",
    ].join(' and ');
    let pageToken;
    do {
      const { data } = await client.files.list({
        q: query,
        fields: 'nextPageToken,incompleteSearch,files(id,appProperties)',
        spaces: 'drive',
        pageSize: 25,
        supportsAllDrives: true,
        includeItemsFromAllDrives: true,
        ...(driveId ? { corpora: 'drive', driveId } : { corpora: 'user' }),
        pageToken,
      }, options);
      const existing = data.files?.find(file => file.appProperties?.fingerprint === fingerprint && file.id);
      if (existing) return { fileId: existing.id, duplicate: true };
      if (data.files?.length) throw new RequestError(409, 'capture_in_use', 'This capture identifier is already in use.');
      if (data.incompleteSearch) {
        throw new RequestError(503, 'drive_temporary', 'The event collection is temporarily unavailable. Please try again.', true);
      }
      pageToken = data.nextPageToken;
    } while (pageToken);

    const { data } = await client.files.create({
      requestBody: {
        name: photoFilename(name, captureId),
        parents: [folderId],
        mimeType: 'image/png',
        appProperties: { captureId, fingerprint },
      },
      media: { mimeType: 'image/png', body: Readable.from([png]) },
      fields: 'id',
      supportsAllDrives: true,
    }, options);
    if (!data.id) throw new RequestError(502, 'drive_response', 'The event collection could not confirm the upload.', true);
    return { fileId: data.id, duplicate: false };
  };
}
