import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import health from '../api/health.js';
import { createUploadHandler } from '../api/upload.js';
import { limits } from '../shared/event.js';
import { driveError } from '../server/drive.js';

const png = await readFile(new URL('../public/frames/gdg-inauguration-2026-placeholder.png', import.meta.url));
const env = {
  GOOGLE_CLIENT_ID: 'unit-test',
  GOOGLE_CLIENT_SECRET: 'unit-test',
  GOOGLE_REFRESH_TOKEN: 'unit-test',
  GOOGLE_DRIVE_FOLDER_ID: 'fake-folder',
  UPLOAD_RATE_LIMIT_READY: '1',
};
const metadata = {
  host: 'snap.example',
  origin: 'https://snap.example',
  'sec-fetch-site': 'same-origin',
  'content-type': 'image/png',
  'x-participant-name': encodeURIComponent('Ana 李'),
  'x-photo-consent': 'yes',
  'x-capture-id': '12345678-1234-4234-8234-123456789abc',
};

async function request(handler, { method = 'POST', headers = {}, body = png } = {}) {
  const result = { headers: {} };
  const req = Readable.from([body]);
  req.method = method;
  req.headers = { ...metadata, ...headers };
  const res = {
    setHeader(key, value) { result.headers[key] = value; },
    end(value) { result.body = JSON.parse(value); },
  };
  await handler(req, res);
  return { status: res.statusCode, ...result };
}

test('health reports availability without exposing configuration', async () => {
  const response = await request(health, { method: 'GET' });
  assert.deepEqual(response.body, { ok: true });
  assert.equal(response.status, 200);
  assert.equal(response.headers['Cache-Control'], 'no-store');
  assert.equal((await request(health)).headers.Allow, 'GET');
});

test('upload rejects invalid methods and unrelated origins before processing data', async () => {
  const api = createUploadHandler(env);
  assert.equal((await request(api, { method: 'GET' })).headers.Allow, 'POST');
  assert.equal((await request(api, { headers: { origin: 'https://others.example' } })).status, 403);
  assert.equal((await request(api, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
});

test('upload requires credentials and distributed rate limiting for deployed environments', async () => {
  const withoutGoogle = await request(createUploadHandler({}));
  assert.equal(withoutGoogle.status, 503);
  assert.equal(withoutGoogle.body.code, 'configuration_required');
  const unprotected = await request(createUploadHandler({ ...env, VERCEL_ENV: 'production', UPLOAD_RATE_LIMIT_READY: '' }));
  assert.equal(unprotected.body.code, 'configuration_required');
  assert.equal(unprotected.body.retryable, false);
});

test('upload requires affirmative consent, a valid name and a capture identifier', async () => {
  const api = createUploadHandler(env);
  assert.equal((await request(api, { headers: { 'x-photo-consent': 'no' } })).body.code, 'consent');
  assert.equal((await request(api, { headers: { 'x-participant-name': '%XY' } })).body.code, 'name');
  assert.equal((await request(api, { headers: { 'x-participant-name': '' } })).body.code, 'name');
  assert.equal((await request(api, { headers: { 'x-capture-id': '../bad' } })).body.code, 'capture_id');
});

test('upload rejects oversized bodies, wrong content type and invalid PNG bytes', async () => {
  const api = createUploadHandler(env);
  assert.equal((await request(api, { headers: { 'content-type': 'application/json' } })).status, 415);
  assert.equal((await request(api, { headers: { 'content-length': String(limits.uploadBytes + 1) } })).status, 413);
  assert.equal((await request(api, { body: Buffer.alloc(limits.uploadBytes + 1) })).status, 413);
  assert.equal((await request(api, { body: Buffer.from('wrong format') })).status, 422);
});

test('upload returns a file identifier only after storage confirms completion', async () => {
  const api = createUploadHandler({ ...env, VERCEL_ENV: 'production', UPLOAD_RATE_LIMIT_READY: '1' }, async photo => {
    assert.equal(photo.name, 'Ana 李');
    assert.equal(photo.captureId, metadata['x-capture-id']);
    assert.deepEqual(photo.png, png);
    assert.match(photo.fingerprint, /^[a-f0-9]{64}$/);
    return { fileId: 'confirmed-file', duplicate: false };
  });
  const response = await request(api);
  assert.equal(response.status, 201);
  assert.deepEqual(response.body, { status: 'uploaded', fileId: 'confirmed-file' });
});

test('concurrent duplicate requests share the in-flight upload', async () => {
  let resolveStorage;
  let calls = 0;
  const api = createUploadHandler(env, () => {
    calls += 1;
    return new Promise(resolve => { resolveStorage = resolve; });
  });
  const first = request(api);
  const repeated = request(api);
  const conflict = await request(api, { headers: { 'x-participant-name': 'different' } });
  assert.equal(conflict.status, 409);
  await setImmediate();
  resolveStorage({ fileId: 'one', duplicate: false });
  const [original, duplicate] = await Promise.all([first, repeated]);
  assert.equal(calls, 1);
  assert.equal(original.status, 201);
  assert.equal(duplicate.status, 200);
  assert.equal(duplicate.body.fileId, original.body.fileId);
});

test('a temporary Google failure is retryable and leaves no stuck in-flight upload', async () => {
  let attempts = 0;
  const api = createUploadHandler(env, () => {
    attempts += 1;
    if (attempts === 1) throw Object.assign(new Error('temporary internal detail'), { response: { status: 503 } });
    return { fileId: 'recovered', duplicate: true };
  });
  const failed = await request(api);
  assert.equal(failed.status, 503);
  assert.equal(failed.body.retryable, true);
  assert.ok(!JSON.stringify(failed.body).includes('internal detail'));
  const retried = await request(api);
  assert.equal(retried.status, 200);
  assert.equal(retried.body.fileId, 'recovered');
  assert.equal(driveError({ response: { status: 400, data: { error: 'invalid_grant' } } }).retryable, false);
});
