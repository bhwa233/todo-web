import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
/* eslint-disable import/extensions -- Noble exports these subpaths with the .js suffix. */
import { pbkdf2 } from '@noble/hashes/pbkdf2.js';
import { sha256 } from '@noble/hashes/sha2.js';
/* eslint-enable import/extensions */
import { sessionRole, SESSION_COOKIE } from '@/lib/auth-session';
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

function wrap(space: string, keyId: string, contentKey: Buffer, password: string, iterations: number) {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = pbkdf2(sha256, password, salt, { c: iterations, dkLen: 32 });
  try {
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from([space, 'key', keyId].join('\0')));
    const packed = Buffer.concat([iv, cipher.update(contentKey), cipher.final(), cipher.getAuthTag()]);
    return {
      format: 1, keyId, iterations, salt: salt.toString('base64'), cipher: packed.toString('base64'),
    };
  } finally {
    key.fill(0);
  }
}

async function initializeSpace(binding: Fetcher, password: string) {
  const contentKey = randomBytes(32);
  try {
    const wrapped = wrap('pane', randomUUID(), contentKey, password, 600_000);
    return await syncPost(binding, 'key', { wrapped });
  } finally {
    contentKey.fill(0);
  }
}

async function rewrap(request: NextRequest, binding: Fetcher) {
  let input: { key?: unknown; previousCipher?: unknown } | null;
  try { input = await request.json() as typeof input; }
  catch { return Response.json({ error: '请求格式无效' }, { status: 400, headers }); }
  // A 32-byte AES key has a fixed, padded Base64 representation.
  if (typeof input?.key !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(input.key)
      || typeof input.previousCipher !== 'string')
    return Response.json({ error: '请求格式无效' }, { status: 400, headers });
  const password = process.env.EDIT_CODE;
  if (!password) return Response.json({ error: '无法读取 Pane 同步密钥' }, { status: 503, headers });
  const url = 'https://pane-sync.internal/v1/key';
  const upstream = await binding.fetch(url);
  if (!upstream.ok) return forward(upstream);
  const { space, wrapped: previous } = await upstream.json<KeyEnvelope>();
  if (previous.cipher !== input.previousCipher)
    return Response.json({ error: 'key_changed' }, { status: 409, headers });

  const contentKey = Buffer.from(input.key, 'base64');
  try {
    const wrapped = wrap(space, previous.keyId, contentKey, password, previous.iterations);
    return forward(await binding.fetch(url, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ previous, wrapped }),
    }));
  } finally {
    contentKey.fill(0);
  }
}

async function handleKeyOperation(request: NextRequest, binding: Fetcher, path: string) {
  let pairing: { code: string; name: string } | undefined;
  let endpoint: string | undefined;
  if (path === 'redeem') {
    let input: { code?: unknown; name?: unknown } | null;
    try { input = await request.json() as typeof input; }
    catch { return Response.json({ error: 'invalid_request' }, { status: 400, headers }); }
    if (typeof input?.code !== 'string' || typeof input?.name !== 'string' || !input.name.trim())
      return Response.json({ error: 'invalid_request' }, { status: 400, headers });
    // Pane uploads to the sync Worker's public address. Check it before the code is consumed.
    endpoint = process.env.PANE_SYNC_ENDPOINT;
    if (!endpoint) return Response.json({ error: 'Pane 同步服务未配置' }, { status: 503, headers });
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
    return Response.json({ ...content, id, token, endpoint }, { headers });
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
  if (path === 'unlock' || path === 'pairing' || redeem || request.method === 'PUT') {
    try {
      if (request.method === 'PUT') return await rewrap(request, binding);
      return await handleKeyOperation(request, binding, path);
    } catch (error) {
      console.error('Pane key operation failed', path, error instanceof Error ? error.name : 'UnknownError');
      const messages: Record<string, string> = { key: '暂时无法更新 Pane 同步密钥', unlock: '暂时无法解锁 Pane 同步数据' };
      const message = messages[path] ?? '暂时无法配对 Pane 设备';
      return Response.json({ error: message }, { status: 500, headers });
    }
  }

  const upstream = await binding.fetch(`https://pane-sync.internal/v1/${path}${request.nextUrl.search}`, {
    method: request.method,
  });
  return forward(upstream);
}

export { handle as GET, handle as POST, handle as PUT, handle as DELETE };
