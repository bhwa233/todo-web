import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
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
  POST: /^(pairing|redeem|unlock)$/,
  PUT: /^key$/,
  DELETE: /^devices\/[0-9a-f-]+$/,
};

type Params = { params: Promise<{ path: string[] }> };
type KeyEnvelope = {
  space: string;
  wrapped: { format: number; keyId: string; iterations: number; salt: string; cipher: string };
};

function syncPost(binding: Fetcher, path: string, body?: object) {
  return binding.fetch(`https://pane-sync.internal/v1/${path}`, {
    method: 'POST',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
}

function forward(upstream: Response) {
  const output = new Headers(headers);
  for (const name of ['Content-Type', 'Content-Length']) {
    const value = upstream.headers.get(name);
    if (value) output.set(name, value);
  }
  return new Response(upstream.body, { status: upstream.status, headers: output });
}

function unwrap({ space, wrapped }: KeyEnvelope, password: string) {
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
      return { space, keyId: wrapped.keyId, key: decrypted.toString('base64') };
    } catch {
      return null;
    } finally {
      decrypted.fill(0);
    }
  } finally {
    key.fill(0);
  }
}

async function initializeSpace(binding: Fetcher, password: string) {
  const space = 'pane';
  const keyId = randomUUID();
  const iterations = 600_000;
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = pbkdf2(sha256, password, salt, { c: iterations, dkLen: 32 });
  const contentKey = randomBytes(32);
  try {
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from([space, 'key', keyId].join('\0')));
    const packed = Buffer.concat([iv, cipher.update(contentKey), cipher.final(), cipher.getAuthTag()]);
    return await syncPost(binding, 'key', { wrapped: {
      format: 1, keyId, iterations, salt: salt.toString('base64'), cipher: packed.toString('base64'),
    } });
  } finally {
    key.fill(0);
    contentKey.fill(0);
  }
}

async function handleKeyOperation(request: NextRequest, binding: Fetcher, path: string) {
  let pairing: { code: string; name: string } | undefined;
  if (path === 'redeem') {
    let input: { code?: unknown; name?: unknown } | null;
    try { input = await request.json() as typeof input; }
    catch { return Response.json({ error: 'invalid_request' }, { status: 400, headers }); }
    if (typeof input?.code !== 'string' || typeof input?.name !== 'string' || !input.name.trim())
      return Response.json({ error: 'invalid_request' }, { status: 400, headers });
    pairing = { code: input.code, name: input.name };
  }

  const password = process.env.EDIT_CODE;
  if (!password)
    return Response.json({ error: '无法读取 Pane 同步密钥' }, { status: 503, headers });

  let upstream = pairing
    ? await syncPost(binding, 'pairing/check', { code: pairing.code })
    : await binding.fetch('https://pane-sync.internal/v1/key');
  if (path === 'pairing' && upstream.status === 404) {
    const { error } = await upstream.json<{ error: string }>();
    if (error !== 'space_not_initialized') return Response.json({ error }, { status: 404, headers });
    upstream = await initializeSpace(binding, password);
  }
  if (!upstream.ok) return forward(upstream);

  const envelope = await upstream.json<KeyEnvelope>();
  if (envelope.wrapped.format !== 1)
    return Response.json({ error: '无法读取 Pane 同步密钥' }, { status: 503, headers });
  const content = unwrap(envelope, password);
  if (!content)
    return Response.json({ error: 'pane_key_rewrap_required' }, { status: 409, headers });

  if (pairing) {
    const redeemed = await syncPost(binding, 'pairing/redeem', { ...pairing, expectedCipher: envelope.wrapped.cipher });
    if (!redeemed.ok) return forward(redeemed);
    const { id, token } = await redeemed.json<{ id: string; token: string }>();
    return Response.json({ ...content, id, token }, { headers });
  }
  if (path === 'pairing') return forward(await syncPost(binding, 'pairing'));
  return Response.json(content, { headers });
}

async function handle(request: NextRequest, context: Params) {
  const path = (await context.params).path.join('/');
  const redeem = path === 'redeem' && request.method === 'POST';
  if (!redeem) {
    const role = await sessionRole(request.cookies.get(SESSION_COOKIE)?.value);
    if (role !== 'admin')
      return Response.json({ error: '需要管理员权限' }, { status: role === 'none' ? 401 : 403, headers });
  }
  const origin = request.headers.get('origin');
  if (request.method !== 'GET' && (!redeem || origin !== null) && origin !== request.nextUrl.origin)
    return Response.json({ error: '请求来源无效' }, { status: 403, headers });
  if (!routes[request.method]?.test(path))
    return Response.json({ error: '找不到接口' }, { status: 404, headers });
  const cloudflare = await import('cloudflare:workers');
  const binding = (cloudflare.env as unknown as { PANE_SYNC?: Fetcher }).PANE_SYNC;
  if (!binding) return Response.json({ error: 'Pane 同步服务未配置' }, { status: 503, headers });
  if (path === 'unlock' || path === 'pairing' || redeem) {
    try {
      return await handleKeyOperation(request, binding, path);
    } catch (error) {
      console.error('Pane key operation failed', path, error instanceof Error ? error.name : 'UnknownError');
      return Response.json({ error: path === 'unlock' ? '暂时无法解锁 Pane 同步数据' : '暂时无法配对 Pane 设备' }, { status: 500, headers });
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
  return forward(upstream);
}

export { handle as GET, handle as POST, handle as PUT, handle as DELETE };
