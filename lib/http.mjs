// أدوات HTTP مشتركة: ردود JSON، أخطاء، قراءة body، كوكيز.
export class HttpError extends Error {
  constructor(status, code, extra = undefined) {
    super(code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export function json(status, body, setCookies = []) {
  const headers = new Headers({
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  for (const c of setCookies) headers.append('set-cookie', c);
  return new Response(JSON.stringify(body), { status, headers });
}

const MAX_BODY = 16 * 1024;

// بنطلب application/json دايماً: ده كمان بيمنع أي موقع تاني يبعت طلبات بكوكيز المستخدم (CSRF).
export async function readJson(request) {
  const ct = request.headers.get('content-type') || '';
  if (!ct.toLowerCase().startsWith('application/json')) throw new HttpError(415, 'json_required');
  const len = Number(request.headers.get('content-length') || 0);
  if (len > MAX_BODY) throw new HttpError(413, 'body_too_large');
  const text = await request.text();
  if (Buffer.byteLength(text) > MAX_BODY) throw new HttpError(413, 'body_too_large');
  let value;
  try { value = JSON.parse(text); } catch { throw new HttpError(400, 'bad_json'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, 'bad_json');
  return value;
}

export function parseCookies(request) {
  const out = {};
  for (const part of (request.headers.get('cookie') || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 1) continue;
    const k = part.slice(0, i).trim();
    if (!(k in out)) out[k] = part.slice(i + 1).trim();
  }
  return out;
}

const secure = () => process.env.LAHZA_ENV !== 'local';

export function setCookie(name, value, { path = '/', maxAgeSeconds }) {
  return [
    `${name}=${value}`, `Path=${path}`, `Max-Age=${maxAgeSeconds}`,
    'HttpOnly', 'SameSite=Lax', secure() ? 'Secure' : null,
  ].filter(Boolean).join('; ');
}

export function clearCookie(name, path = '/') {
  return setCookie(name, '', { path, maxAgeSeconds: 0 });
}
