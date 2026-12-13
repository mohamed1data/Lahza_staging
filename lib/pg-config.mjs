import { readFileSync } from 'node:fs';

// يحوّل connection string لإعدادات pg مع SSL صح.
// sslmode بيتشال من الرابط عشان مايلغيش إعدادات SSL اللي تحت.
export function pgConfig(url, name) {
  if (!url) throw new Error(`${name} مش موجود في .env`);
  const u = new URL(url);
  u.searchParams.delete('sslmode');
  const local = ['localhost', '127.0.0.1', '::1'].includes(u.hostname);
  let ssl = false;
  if (!local) {
    const ca = process.env.PG_SSL_CA_FILE;
    if (ca) {
      ssl = { ca: readFileSync(ca, 'utf8'), rejectUnauthorized: true };
    } else {
      ssl = { rejectUnauthorized: false };
      if (!pgConfig.warned) {
        console.warn('⚠️  PG_SSL_CA_FILE مش متحدد: الاتصال مشفر لكن شهادة السيرفر مش متأكد منها. حط شهادة Supabase قبل الإنتاج.');
        pgConfig.warned = true;
      }
    }
  }
  return { connectionString: u.toString(), ssl };
}

export function requireSafeEnv() {
  const env = process.env.LAHZA_ENV;
  if (!['local', 'staging'].includes(env)) {
    throw new Error(`LAHZA_ENV لازم يبقى local أو staging (الحالي: ${env ?? 'فاضي'}). الاختبارات مش بتشتغل على الإنتاج.`);
  }
}
