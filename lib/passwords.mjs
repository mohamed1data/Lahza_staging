// تشفير الباسوردات والـ PINs بـ scrypt. الداتابيز بتشوف الـ hash بس.
import { scrypt, randomBytes, timingSafeEqual, createHash } from 'node:crypto';

const N = 16384, R = 8, P = 1, LEN = 32;

const derive = (secret, salt, n, r, p) => new Promise((ok, fail) =>
  scrypt(secret, salt, LEN, { N: n, r, p, maxmem: 64 * 1024 * 1024 }, (e, k) => (e ? fail(e) : ok(k))));

export async function hashSecret(secret) {
  const salt = randomBytes(16);
  const key = await derive(secret, salt, N, R, P);
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

// hash وهمي: لو اليوزر مش موجود بنحسب برضو، عشان الوقت مايفضحش مين موجود ومين لأ.
let dummy;
export async function verifySecret(secret, stored) {
  dummy ??= await hashSecret('lahza-dummy-secret');
  const parts = String(stored || dummy).split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, salt, hash] = parts;
  const key = await derive(String(secret), Buffer.from(salt, 'base64url'), Number(n), Number(r), Number(p));
  const want = Buffer.from(hash, 'base64url');
  return stored != null && key.length === want.length && timingSafeEqual(key, want);
}

// بصمة صغيرة للـ hash بتتحط في كوكي الموظف: لو الباسورد اتغير، كل الأجهزة القديمة بتخرج.
export const fingerprint = (stored) => createHash('sha256').update(stored).digest('hex').slice(0, 16);
