import { methodNotAllowed, sendJson } from '../server/http.js';

export default function health(req, res) {
  if (req.method !== 'GET') return methodNotAllowed(res, 'GET');
  return sendJson(res, 200, { ok: true });
}
