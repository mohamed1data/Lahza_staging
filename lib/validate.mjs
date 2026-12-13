import { HttpError } from './http.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v) => typeof v === 'string' && UUID.test(v);

export function uuid(v, field) {
  if (!isUuid(v)) throw new HttpError(422, 'invalid_field', { field });
  return v.toLowerCase();
}

export function int(v, field, min, max) {
  if (!Number.isInteger(v) || v < min || v > max) throw new HttpError(422, 'invalid_field', { field });
  return v;
}

export function text(v, field, min, max, fallback) {
  if (v === undefined && fallback !== undefined) return fallback;
  if (typeof v !== 'string') throw new HttpError(422, 'invalid_field', { field });
  const t = v.trim();
  if (t.length < min || t.length > max) throw new HttpError(422, 'invalid_field', { field });
  return t;
}

export function oneOf(v, field, options) {
  if (!options.includes(v)) throw new HttpError(422, 'invalid_field', { field });
  return v;
}

export function idempotencyKey(v) {
  if (typeof v !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(v)) throw new HttpError(422, 'invalid_field', { field: 'idempotency_key' });
  return v;
}
