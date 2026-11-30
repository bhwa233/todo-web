import { createDecipheriv } from 'node:crypto';
/* eslint-disable import/extensions -- Noble exports these subpaths with the .js suffix. */
import { pbkdf2 } from '@noble/hashes/pbkdf2.js';
import { sha256 } from '@noble/hashes/sha2.js';
/* eslint-enable import/extensions */
import { sessionRole, SESSION_COOKIE, verifyAccessCode } from '@/lib/auth-session';
import type { NextRequest } from 'next/server';

export const dynamic = 'force-dynamic';

const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
const routes: Record<string, RegExp> = {
  GET: /^(key|notes|clipboard|devices|images\/[0-9a-f-]+\/(original|thumbnail))$/,
  POST: /^(pairing|unlock)$/,
  PUT: /^key$/,
  DELETE: /^devices\/[0-9a-f-]+$/,
};

type Params = { params: Promise<{ path: string[] }> };

async function unlock(binding: Fetcher) {
  const upstream = await binding.fetch('https://pane-sync.internal/v1/key');
  if (!upstream.ok)
    return new Response(upstream.body, { status: upstream.status, headers: { ...headers, 'Content-Type': 'application/json' } });

  const password = process.env.EDIT_CODE;
  const { space, wrapped } = await upstream.json<{
    space: string;
    wrapped: { format: number; keyId: string; iterations: number; salt: string; cipher: string };
  }>();
  if (!password || wrapped.format !== 1)
    return Response.json({ error: '无法读取 Pane 同步密钥' }, { status: 503, headers });

  const salt = Buffer.from(wrapped.salt, 'base64');
  const packed = Buffer.from(wrapped.cipher, 'base64');
  // Workers caps native PBKDF2 at 100,000 rounds. Existing Pane wrappers use at least 600,000.
  const key = pbkdf2(sha256, password, salt, { c: wrapped.iterations, dkLen: 32 });
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, packed.subarray(0, 12));
    decipher.setAAD(Buffer.from([space, 'key', wrapped.keyId].join('\0')));
    decipher.setAuthTag(packed.subarray(-16));
    const decrypted = decipher.update(packed.subarray(12, -16));
    try {
      decipher.final();
      return Response.json({ space, keyId: wrapped.keyId, key: decrypted.toString('base64') }, { headers });
    } catch {
      return Response.json({ error: 'pane_key_rewrap_required' }, { status: 409, headers });
    } finally {
      decrypted.fill(0);
    }
  } finally {
    key.fill(0);
  }
}

async function handle(request: NextRequest, context: Params) {
  const role = await sessionRole(request.cookies.get(SESSION_COOKIE)?.value);
  if (role !== 'admin')
    return Response.json({ error: '需要管理员权限' }, { status: role === 'none' ? 401 : 403, headers });
  if (request.method !== 'GET' && request.headers.get('origin') !== request.nextUrl.origin)
    return Response.json({ error: '请求来源无效' }, { status: 403, headers });
  const path = (await context.params).path.join('/');
  if (!routes[request.method]?.test(path))
    return Response.json({ error: '找不到接口' }, { status: 404, headers });
  const cloudflare = await import('cloudflare:workers');
  const binding = (cloudflare.env as unknown as { PANE_SYNC?: Fetcher }).PANE_SYNC;
  if (!binding) return Response.json({ error: 'Pane 同步服务未配置' }, { status: 503, headers });
  if (path === 'unlock') {
    try {
      return await unlock(binding);
    } catch (error) {
      console.error('Pane unlock failed', error instanceof Error ? error.name : 'UnknownError');
      return Response.json({ error: '暂时无法解锁 Pane 同步数据' }, { status: 500, headers });
    }
  }

  let body: string | undefined;
  if (request.method === 'PUT') {
    let input: { password?: unknown; previous?: unknown; wrapped?: unknown } | null;
    try { input = await request.json() as typeof input; }
    catch { return Response.json({ error: '请求格式无效' }, { status: 400, headers }); }
    if (typeof input?.password !== 'string' || verifyAccessCode(input.password) !== 'admin')
      return Response.json({ error: '当前 own 管理员密码不正确' }, { status: 403, headers });
    body = JSON.stringify({ previous: input.previous, wrapped: input.wrapped });
  }

  const upstream = await binding.fetch(`https://pane-sync.internal/v1/${path}${request.nextUrl.search}`, {
    method: request.method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body,
  });
  const output = new Headers(headers);
  for (const name of ['Content-Type', 'Content-Length']) {
    const value = upstream.headers.get(name);
    if (value) output.set(name, value);
  }
  return new Response(upstream.body, { status: upstream.status, headers: output });
}

export { handle as GET, handle as POST, handle as PUT, handle as DELETE };
