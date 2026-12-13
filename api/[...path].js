// نقطة الدخول على Vercel: كل /api/* بيعدي من الراوتر.
import { handle } from '../lib/router.mjs';

export const GET = handle;
export const POST = handle;
export const PATCH = handle;
