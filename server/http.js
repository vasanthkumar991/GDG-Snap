export class RequestError extends Error {
  constructor(status, code, message, retryable = false) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryable = retryable;
  }
}

export function sendJson(res, status, data) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data));
}

export function methodNotAllowed(res, method) {
  res.setHeader('Allow', method);
  sendJson(res, 405, { status: 'error', code: 'method_not_allowed' });
}

export function requireSameOrigin(req, vercelEnv) {
  const origin = req.headers.origin;
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin') {
    throw new RequestError(403, 'origin', 'Upload is only available from the photo booth.');
  }

  let url;
  try {
    url = new URL(origin);
  } catch {
    throw new RequestError(403, 'origin', 'Upload is only available from the photo booth.');
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  const deployed = vercelEnv && vercelEnv !== 'development';
  const expected = deployed || !local ? 'https:' : url.protocol;
  if (!['http:', 'https:'].includes(expected) || url.protocol !== expected || url.host !== req.headers.host?.toLowerCase()) {
    throw new RequestError(403, 'origin', 'Upload is only available from the photo booth.');
  }
}

export async function readBinary(req, maxBytes) {
  const oversized = () => new RequestError(413, 'size', 'This PNG exceeds the event collection upload limit.');
  const length = req.headers['content-length'];
  if (length && (!/^\d+$/.test(length) || Number(length) > maxBytes)) throw oversized();

  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBytes) throw oversized();
    chunks.push(chunk);
  }
  if (length !== undefined && size !== Number(length)) throw new RequestError(400, 'body', 'The PNG transfer was incomplete.', true);
  return Buffer.concat(chunks, size);
}
