// حد أقصى للمحاولات (دخول الموظفين، كود الترابيزة). متخزن في الداتابيز لكل مطعم.
import { createHash } from 'node:crypto';

const keyHash = (k) => createHash('sha256').update(k).digest('hex');

export async function isLocked(c, key) {
  const r = await c.query('SELECT locked_until > now() AS locked FROM app.login_attempts WHERE key_hash = $1', [keyHash(key)]);
  return r.rows[0]?.locked === true;
}

export async function recordFailure(c, tenantId, key, maxAttempts, lockMinutes) {
  await c.query(`
    INSERT INTO app.login_attempts AS a (tenant_id, key_hash, attempts) VALUES ($1, $2, 1)
    ON CONFLICT (tenant_id, key_hash) DO UPDATE SET
      attempts = CASE WHEN a.attempts + 1 >= $3 THEN 0 ELSE a.attempts + 1 END,
      locked_until = CASE WHEN a.attempts + 1 >= $3 THEN now() + make_interval(mins => $4) ELSE a.locked_until END`,
    [tenantId, keyHash(key), maxAttempts, lockMinutes]);
}

export async function clearFailures(c, key) {
  await c.query('DELETE FROM app.login_attempts WHERE key_hash = $1', [keyHash(key)]);
}
