// نقطة الدخول على Vercel: vercel.json بيحوّل كل /api/* هنا، والمسار الأصلي بييجي في __p.
import { handle } from '../lib/router.mjs';

function entry(request) {
  const url = new URL(request.url);
  const path = url.searchParams.get('__p');
  if (path === null) return handle(request);
  url.searchParams.delete('__p');
  url.pathname = `/api/${path}`;
  return handle(new Request(url, request));
}

export const GET = entry;
export const POST = entry;
export const PATCH = entry;
