export interface WrappedKey {
  format: number;
  keyId: string;
  iterations: number;
  salt: string;
  cipher: string;
}

export interface KeyEnvelope {
  space: string;
  wrapped: WrappedKey;
}

export interface PaneSession {
  space: string;
  key: CryptoKey;
  keyId: string;
}

const utf8 = new TextEncoder();
const decoder = new TextDecoder();
const MIN_ITERATIONS = 600_000;

function aad(...fields: string[]): Uint8Array<ArrayBuffer> {
  return utf8.encode(fields.join('\0'));
}

function decodeBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

async function passwordKey(password: string, salt: Uint8Array<ArrayBuffer>, rounds: number) {
  const input = await crypto.subtle.importKey('raw', utf8.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: rounds },
    input,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt'],
  );
}

function openCipher(key: CryptoKey, bytes: Uint8Array<ArrayBuffer>, additionalData: Uint8Array<ArrayBuffer>) {
  return crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: bytes.subarray(0, 12), additionalData, tagLength: 128 },
    key,
    bytes.subarray(12),
  );
}

async function unwrap(space: string, wrapped: WrappedKey, password: string) {
  if (wrapped.format !== 1 || !Number.isInteger(wrapped.iterations) || wrapped.iterations < MIN_ITERATIONS) {
    throw new Error('无法识别同步密钥格式');
  }
  const key = await passwordKey(password, decodeBase64(wrapped.salt), wrapped.iterations);
  return new Uint8Array(await openCipher(key, decodeBase64(wrapped.cipher), aad(space, 'key', wrapped.keyId)));
}

export async function importContentKey(payload: { space: string; keyId: string; key: string }): Promise<PaneSession> {
  const raw = decodeBase64(payload.key);
  try {
    const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
    return { space: payload.space, key, keyId: payload.keyId.replaceAll('-', '') };
  } finally {
    raw.fill(0);
  }
}

export async function recoverContentKey(space: string, wrapped: WrappedKey, previous: string): Promise<string> {
  const raw = await unwrap(space, wrapped, previous);
  try {
    return encodeBase64(raw);
  } finally {
    raw.fill(0);
  }
}

export function decrypt(
  session: PaneSession,
  bytes: Uint8Array<ArrayBuffer>,
  kind: string,
  entity: string,
  field: string,
): Promise<ArrayBuffer> {
  const keyId = Array.from(bytes.subarray(1, 17), byte => byte.toString(16).padStart(2, '0')).join('');
  if (bytes.length < 45 || bytes[0] !== 1 || keyId !== session.keyId) {
    throw new Error('无法识别数据密文格式');
  }
  return openCipher(session.key, bytes.subarray(17), aad(session.space, kind, entity, field));
}

export async function decryptJson<T>(
  session: PaneSession,
  cipher: string,
  kind: string,
  entity: string,
  field: string,
): Promise<T> {
  const plain = await decrypt(session, decodeBase64(cipher), kind, entity, field);
  return JSON.parse(decoder.decode(plain)) as T;
}
