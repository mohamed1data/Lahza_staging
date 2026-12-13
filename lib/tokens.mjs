// توكنز موقّعة (HMAC-SHA256) للكوكيز. محدش يقدر يعدّل فيها من غير ما التوقيع يبوظ.
import { createHmac, timingSafeEqual } from 'node:crypto';

function key() {
  const k = process.env.SESSION_SECRET;
  if (!k || k.length < 32) throw new Error('SESSION_SECRET لازم يبقى ٣٢ حرف على الأقل');
  return k;
}

const mac = (purpose, body) => createHmac('sha256', key()).update(`${purpose}.${body}`).digest('base64url');

// purpose بيمنع إن توكن معمول لحاجة يتستخدم في حاجة تانية (كوكي الترابيزة مكان كوكي الموظف مثلاً).
export function sign(purpose, payload, ttlSeconds) {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + ttlSeconds })).toString('base64url');
  return `${body}.${mac(purpose, body)}`;
}

export function verify(purpose, token) {
  if (typeof token !== 'string' || token.length > 2048) return null;
  const i = token.indexOf('.');
  if (i < 1) return null;
  const body = token.slice(0, i);
  const given = Buffer.from(token.slice(i + 1));
  const expected = Buffer.from(mac(purpose, body));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  let p;
  try { p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { return null; }
  if (!p || typeof p.exp !== 'number' || p.exp < Math.floor(Date.now() / 1000)) return null;
  return p;
}
