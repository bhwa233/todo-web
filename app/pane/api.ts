import { decrypt, decryptJson, importContentKey, type KeyEnvelope, type PaneSession } from './crypto';

export type PaneTab = 'notes' | 'clipboard';

export interface PaneDevice {
  id: string;
  name: string;
  pairedAt: number;
  revokedAt: number | null;
}

export interface PaneNote {
  id: string;
  title: string;
  body: string;
  category: string;
  tags: string[];
  labels: string[];
  version: number;
}

export interface PaneClipboardItem {
  id: string;
  objectId: string | null;
  copiedAt: number;
  operationId: string;
  deviceId: string;
  deviceKey: string;
  deviceName: string;
  deviceRevoked: boolean;
  deviceLabel: string;
  kind: string;
  kindLabel: string;
  text: string;
  source: string;
}

export const CLIPBOARD_KINDS = [
  ['Text', '文本'],
  ['Code', '代码'],
  ['Link', '链接'],
  ['Color', '颜色'],
  ['Image', '图片'],
] as const;

export const CLIPBOARD_KIND_LABELS: Record<string, string> = Object.fromEntries(CLIPBOARD_KINDS);

const ERROR_MESSAGES: Record<string, string> = {
  space_not_initialized: '请先在「设备与密钥」中配对第一台 Pane 设备。',
  pane_key_rewrap_required: '当前管理员密码无法解开同步密钥。请在「设备与密钥」中打开「同步密钥恢复」。',
  key_changed: '同步密钥已被更新。请刷新网页后重试。',
};

export async function paneFetch(path: string, options?: RequestInit): Promise<Response> {
  const response = await fetch(`/api/pane/${path}`, { cache: 'no-store', ...options });
  if (!response.ok) {
    if (response.status === 401) {
      window.location.replace('/login');
      throw new DOMException('Session expired', 'AbortError');
    }
    let body: { error?: string } | undefined;
    try {
      body = await response.json();
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
    const message = (body?.error && ERROR_MESSAGES[body.error]) ?? body?.error;
    throw new Error(message || `请求失败 (HTTP ${response.status})`);
  }
  return response;
}

export async function paneRead<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await paneFetch(path, options);
  try {
    return (await response.json()) as T;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new Error(`Pane 接口返回了无效数据 (HTTP ${response.status})`);
  }
}

export async function unlockSession(signal?: AbortSignal): Promise<PaneSession> {
  const payload = await paneRead<{ space: string; keyId: string; key: string }>('unlock', {
    method: 'POST',
    signal,
  });
  return importContentKey(payload);
}

export async function fetchDevices(signal?: AbortSignal): Promise<PaneDevice[]> {
  const data = await paneRead<{ devices: PaneDevice[] }>('devices', { signal });
  return data.devices ?? [];
}

export async function revokeDevice(id: string): Promise<void> {
  await paneFetch(`devices/${id}`, { method: 'DELETE' });
}

export async function createPairing(): Promise<{ code: string; expiresAt: number }> {
  return paneRead<{ code: string; expiresAt: number }>('pairing', { method: 'POST' });
}

export async function fetchKeyEnvelope(): Promise<KeyEnvelope> {
  return paneRead<KeyEnvelope>('key');
}

export async function rewrapKey(previousCipher: string, key: string): Promise<void> {
  await paneFetch('key', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ previousCipher, key }),
  });
}

export async function fetchImageBlobUrl(
  session: PaneSession,
  id: string,
  variant: 'original' | 'thumbnail',
  signal?: AbortSignal,
): Promise<string> {
  const response = await paneFetch(`images/${id}/${variant}`, { signal });
  const buffer = await response.arrayBuffer();
  const image = await decrypt(session, new Uint8Array(buffer), 'image', id, variant);
  signal?.throwIfAborted();
  return URL.createObjectURL(new Blob([image], { type: 'image/png' }));
}

interface RawNoteRecord {
  entity: string;
  field: string;
  cipher: string;
  version: number;
}

interface NotesPage {
  records: RawNoteRecord[];
  next: number;
  through: number;
  more: boolean;
}

interface DecryptedNoteContent {
  Title?: string;
  Body?: string;
}

export async function fetchNotes(
  session: PaneSession,
  signal: AbortSignal,
  onProgress?: (count: number) => void,
): Promise<PaneNote[]> {
  let after = 0;
  let through: number | undefined;
  let more = false;
  const notes = new Map<
    string,
    {
      content?: DecryptedNoteContent;
      category?: string;
      tags?: string[] | null;
      recycled?: boolean;
      version: number;
    }
  >();

  do {
    const query = new URLSearchParams({ after: String(after) });
    if (through !== undefined) query.set('through', String(through));
    const page = await paneRead<NotesPage>(`notes?${query.toString()}`, { signal });
    ({ next: after, through, more } = page);
    const fields = await Promise.all(
      page.records.map(async record => ({
        entity: record.entity,
        field: record.field,
        value: await decryptJson<unknown>(session, record.cipher, 'note', record.entity, record.field),
        version: record.version,
      })),
    );
    for (const item of fields) {
      let note = notes.get(item.entity);
      if (!note) {
        note = { version: 0 };
        notes.set(item.entity, note);
      }
      if (item.field === 'content') note.content = item.value as DecryptedNoteContent;
      else if (item.field === 'category') note.category = String(item.value ?? '');
      else if (item.field === 'tags') note.tags = Array.isArray(item.value) ? (item.value as string[]) : null;
      else if (item.field === 'recycled') note.recycled = Boolean(item.value);
      note.version = Math.max(note.version, item.version);
    }
    onProgress?.(notes.size);
  } while (more);

  signal.throwIfAborted();
  return Array.from(notes.entries())
    .filter(([, note]) => !note.recycled && note.content)
    .sort(([, a], [, b]) => b.version - a.version)
    .map(([id, note]) => {
      const category = note.category?.trim() ?? '';
      const tags = (note.tags ?? []).filter(Boolean);
      const labels = Array.from(new Set([category, ...tags].filter(Boolean)));
      return {
        id,
        title: note.content?.Title || '',
        body: note.content?.Body || '',
        category,
        tags,
        labels,
        version: note.version,
      };
    });
}

interface RawClipboardRow {
  id: string;
  cipher: string;
  objectId: string | null;
  deviceId?: string | null;
  copiedAt: number;
  operationId: string;
}

interface ClipboardPage {
  entries: RawClipboardRow[];
  more: boolean;
}

interface DecryptedClipValue {
  Kind?: string;
  Text?: string | null;
  Source?: string | null;
}

export async function fetchClipboard(
  session: PaneSession,
  signal: AbortSignal,
  onProgress?: (count: number) => void,
): Promise<PaneClipboardItem[]> {
  let cursor = '';
  let more = false;
  const rawList: Array<RawClipboardRow & { value: DecryptedClipValue }> = [];
  const devicesPromise = fetchDevices(signal).catch(() => [] as PaneDevice[]);

  do {
    const page = await paneRead<ClipboardPage>(`clipboard${cursor}`, { signal });
    more = page.more;
    const decrypted = await Promise.all(
      page.entries.map(async row => ({
        ...row,
        value: await decryptJson<DecryptedClipValue>(session, row.cipher, 'clipboard', row.id, ''),
      })),
    );
    rawList.push(...decrypted);
    onProgress?.(rawList.length);
    const last = page.entries.at(-1);
    if (last) cursor = `?before=${last.copiedAt}&operation=${last.operationId}`;
  } while (more);

  const devices = await devicesPromise;
  signal.throwIfAborted();

  const deviceMap = new Map(devices.map(device => [device.id, device]));
  return rawList.map(row => {
    const deviceId = row.deviceId ?? '';
    const device = deviceMap.get(deviceId);
    const deviceName = device?.name || '未知设备';
    const deviceRevoked = Boolean(device?.revokedAt);
    const deviceLabel = deviceRevoked ? `${deviceName}（已撤销）` : deviceName;
    const deviceKey = deviceId || '__unknown__';
    const kind = row.value.Kind || (row.objectId ? 'Image' : 'Text');
    const kindLabel = CLIPBOARD_KIND_LABELS[kind] ?? kind;
    return {
      id: row.id,
      objectId: row.objectId,
      copiedAt: row.copiedAt,
      operationId: row.operationId,
      deviceId,
      deviceKey,
      deviceName,
      deviceRevoked,
      deviceLabel,
      kind,
      kindLabel,
      text: row.value.Text ?? '',
      source: row.value.Source ?? '',
    };
  });
}
