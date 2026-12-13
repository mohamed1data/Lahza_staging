// سيرفر محلي للتجربة: http://localhost:3000/api/...  (بيستخدم نفس الراوتر اللي على Vercel)
import { createServer } from 'node:http';
import { handle } from '../lib/router.mjs';
import { readFile } from 'node:fs/promises';

createServer(async (req, res) => {
  const page = req.url === '/admin' ? 'admin.html' : /^\/t\/[A-Za-z0-9_-]{22}$/.test(req.url) ? 't.html' : /^\/s\/[a-z0-9-]+$/.test(req.url) ? 'staff.html' : null;
  if (page) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(await readFile(new URL(`../public/${page}`, import.meta.url)));
  }
  const chunks = [];
  for await (const ch of req) chunks.push(ch);
  const body = chunks.length ? Buffer.concat(chunks) : undefined;
  const request = new Request(`http://localhost:3000${req.url}`, {
    method: req.method, headers: req.headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : body,
  });
  const response = await handle(request);
  const headers = Object.fromEntries([...response.headers].filter(([k]) => k !== 'set-cookie'));
  const cookies = response.headers.getSetCookie();
  if (cookies.length) headers['set-cookie'] = cookies;
  res.writeHead(response.status, headers);
  res.end(Buffer.from(await response.arrayBuffer()));
}).listen(3000, () => console.log('lahza dev → http://localhost:3000/t/<توكن الترابيزة>'));
