const utf8 = new TextEncoder();
const decoder = new TextDecoder();
const aad = (...fields) => utf8.encode(fields.join('\0'));
const decode = value => Uint8Array.from(atob(value), char => char.charCodeAt(0));
const encode = bytes => btoa(String.fromCharCode(...bytes));
const iterations = 600_000;

async function passwordKey(password, salt, rounds) {
  const input = await crypto.subtle.importKey('raw', utf8.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: rounds },
    input, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
}

function open(key, bytes, additionalData) {
  return crypto.subtle.decrypt({
    name: 'AES-GCM', iv: bytes.subarray(0, 12), additionalData, tagLength: 128,
  }, key, bytes.subarray(12));
}

async function unwrap(space, wrapped, password) {
  if (wrapped.format !== 1 || !Number.isInteger(wrapped.iterations) || wrapped.iterations < iterations)
    throw new Error('无法识别同步密钥格式');
  const key = await passwordKey(password, decode(wrapped.salt), wrapped.iterations);
  return new Uint8Array(await open(key, decode(wrapped.cipher), aad(space, 'key', wrapped.keyId)));
}

export async function importContentKey({ space, keyId, key: encoded }) {
  const raw = decode(encoded);
  try {
    const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
    return { space, key, keyId: keyId.replaceAll('-', '') };
  } finally { raw.fill(0); }
}

export async function recoverContentKey(space, wrapped, previous) {
  const raw = await unwrap(space, wrapped, previous);
  try {
    return encode(raw);
  } finally { raw.fill(0); }
}

export function decrypt(session, bytes, kind, entity, field) {
  const keyId = Array.from(bytes.subarray(1, 17), byte => byte.toString(16).padStart(2, '0')).join('');
  if (bytes.length < 45 || bytes[0] !== 1 || keyId !== session.keyId)
    throw new Error('无法识别数据密文格式');
  return open(session.key, bytes.subarray(17), aad(session.space, kind, entity, field));
}

export async function decryptJson(session, cipher, kind, entity, field) {
  return JSON.parse(decoder.decode(await decrypt(session, decode(cipher), kind, entity, field)));
}
