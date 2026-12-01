import { decrypt, decryptJson, importContentKey, recoverContentKey } from './crypto.mjs';

const byId = id => document.getElementById(id);
const content = byId('content');
const status = byId('status');
const management = byId('management');
const deviceStatus = byId('device-status');
const preview = byId('preview');
const urls = new Set();
const formatter = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'medium' });
let session;
let request;
let thumbnailObserver;

function node(tag, text) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  return element;
}

function button(text, action) {
  const element = node('button', text);
  element.type = 'button';
  element.className = 'button button-outline button-small';
  element.addEventListener('click', action);
  return element;
}

function problem(error) {
  if (error.name !== 'AbortError') announce(error.message);
}

function announce(message) {
  (management.open ? deviceStatus : status).textContent = message;
}

async function api(path, options) {
  const response = await fetch('/api/pane/' + path, { cache: 'no-store', ...options });
  if (!response.ok) {
    if (response.status === 401) {
      clearSession();
      location.replace('/login');
      throw new DOMException('Session expired', 'AbortError');
    }
    let body;
    try {
      body = await response.json();
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      // An infrastructure error can return an empty or non-JSON response.
    }
    const message = {
      space_not_initialized: '请先在「设备与密钥」中配对第一台 Pane 设备。',
      pane_key_rewrap_required: '当前管理员密码无法解开同步密钥。请在「设备与密钥」中打开「同步密钥恢复」。',
      key_changed: '同步密钥已被更新。请刷新网页后重试。',
    }[body?.error] ?? body?.error;
    throw new Error(message || `请求失败 (HTTP ${response.status})`);
  }
  return response;
}

async function read(path, options) {
  const response = await api(path, options);
  try {
    return await response.json();
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new Error(`Pane 接口返回了无效数据 (HTTP ${response.status})`);
  }
}

function clearPreview() {
  const image = preview.querySelector('img');
  if (image.hasAttribute('src')) {
    URL.revokeObjectURL(image.src);
    urls.delete(image.src);
    image.removeAttribute('src');
  }
  preview.querySelector('a').removeAttribute('href');
}

function clearContent() {
  request?.abort();
  thumbnailObserver?.disconnect();
  thumbnailObserver = undefined;
  if (preview.open) preview.close();
  clearPreview();
  for (const url of urls) URL.revokeObjectURL(url);
  urls.clear();
  content.replaceChildren();
}

function clearSession() {
  session = undefined;
  clearContent();
  if (management.open) management.close();
  content.hidden = true;
  status.textContent = '';
}

function viewed() {
  return location.pathname.endsWith('/clipboard') ? 'clipboard' : 'notes';
}

function selectTab() {
  const selected = viewed();
  for (const id of ['notes', 'clipboard']) {
    const link = byId(id);
    if (id === selected) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
}

function copy(text) {
  const control = button('复制', async () => {
    try {
      await navigator.clipboard.writeText(text);
      announce('已复制');
    } catch (error) { problem(error); }
  });
  const namespace = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(namespace, 'svg');
  const use = document.createElementNS(namespace, 'use');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'icon');
  use.setAttribute('href', '/pane-assets/icons.svg#copy');
  svg.append(use);
  control.prepend(svg);
  return control;
}

async function loadNotes(active, signal) {
  let after = 0;
  let through;
  let more;
  const notes = new Map();
  do {
    const query = new URLSearchParams({ after: String(after) });
    if (through !== undefined) query.set('through', String(through));
    const page = await read('notes?' + query, { signal });
    ({ next: after, through, more } = page);
    const fields = await Promise.all(page.records.map(async record => [
      record.entity, record.field, await decryptJson(active, record.cipher, 'note', record.entity, record.field), record.version,
    ]));
    for (const [entity, field, value, version] of fields) {
      if (!notes.has(entity)) notes.set(entity, {});
      const note = notes.get(entity);
      note[field] = value;
      note.version = Math.max(note.version ?? 0, version);
    }
  } while (more);
  signal.throwIfAborted();
  const list = Array.from(notes.values()).filter(note => !note.recycled && note.content).sort((a, b) => b.version - a.version);
  const search = node('input');
  search.type = 'search';
  search.placeholder = '搜索便签';
  search.setAttribute('aria-label', '搜索便签');
  const results = node('div');
  results.className = 'entry-list';
  function render() {
    const query = search.value.trim().toLocaleLowerCase();
    const rows = [];
    for (const note of list) {
      const { Title: title, Body: body } = note.content;
      if (query && ![title, body, note.category, ...(note.tags ?? [])].some(text => text?.toLocaleLowerCase().includes(query))) continue;
      const row = node('article');
      const top = node('div');
      top.className = 'toolbar';
      top.append(node('h2', title || '无标题'), copy(body));
      row.append(top);
      const labels = [note.category, ...(note.tags ?? [])].filter(Boolean);
      if (labels.length) row.append(node('small', Array.from(new Set(labels)).join(' · ')));
      row.append(node('pre', body));
      rows.push(row);
    }
    results.replaceChildren(...(rows.length ? rows : [empty(query ? '没有匹配的便签' : '暂无便签')]));
  }
  search.addEventListener('input', render);
  content.replaceChildren(search, results);
  render();
}

async function imageUrl(active, id, variant, signal) {
  const response = await api(`images/${id}/${variant}`, { signal });
  const image = await decrypt(active, new Uint8Array(await response.arrayBuffer()), 'image', id, variant);
  signal.throwIfAborted();
  const url = URL.createObjectURL(new Blob([image], { type: 'image/png' }));
  urls.add(url);
  return url;
}

async function openPreview(active, id, signal) {
  clearPreview();
  const url = await imageUrl(active, id, 'original', signal);
  clearPreview();
  preview.querySelector('img').src = url;
  preview.querySelector('a').href = url;
  if (!preview.open) preview.showModal();
}

async function loadClipboard(active, signal) {
  let cursor = '';
  let more;
  const list = [];
  do {
    const page = await read('clipboard' + cursor, { signal });
    more = page.more;
    list.push(...await Promise.all(page.entries.map(async row => ({
      ...row, value: await decryptJson(active, row.cipher, 'clipboard', row.id, ''),
    }))));
    const last = page.entries.at(-1);
    if (last) cursor = '?before=' + last.copiedAt + '&operation=' + last.operationId;
  } while (more);
  signal.throwIfAborted();
  const images = new Map();
  thumbnailObserver = new IntersectionObserver(items => {
    for (const item of items) {
      if (!item.isIntersecting) continue;
      thumbnailObserver?.unobserve(item.target);
      imageUrl(active, images.get(item.target), 'thumbnail', signal)
        .then(url => { item.target.src = url; }, problem);
    }
  });
  const rows = list.map(row => {
    const article = node('article');
    const top = node('div');
    top.className = 'toolbar';
    top.append(node('small', [formatter.format(row.copiedAt), row.value.Source].filter(Boolean).join(' · ')));
    article.append(top);
    if (row.objectId) {
      const image = node('img');
      image.alt = '剪贴板缩略图';
      image.className = 'thumb';
      images.set(image, row.objectId);
      thumbnailObserver.observe(image);
      const open = button('查看原图', () => openPreview(active, row.objectId, signal).catch(problem));
      top.append(open);
      article.append(image);
    } else {
      top.append(copy(row.value.Text ?? ''));
      article.append(node('pre', row.value.Text ?? ''));
    }
    return article;
  });
  const entries = node('div');
  entries.className = 'entry-list';
  entries.append(...(rows.length ? rows : [empty('暂无剪贴板记录')]));
  content.replaceChildren(entries);
}

function empty(text) {
  const element = node('p', text);
  element.className = 'empty';
  return element;
}

async function show() {
  selectTab();
  clearContent();
  request = new AbortController();
  const { signal } = request;
  const load = viewed() === 'notes' ? loadNotes : loadClipboard;
  status.textContent = '正在读取…';
  try {
    if (!session) {
      const key = await importContentKey(await read('unlock', { method: 'POST', signal }));
      signal.throwIfAborted();
      session = key;
    }
    content.hidden = false;
    await load(session, signal);
    signal.throwIfAborted();
    status.textContent = '';
  } catch (error) { problem(error); }
}

for (const id of ['notes', 'clipboard']) {
  byId(id).addEventListener('click', event => {
    if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    history.pushState(null, '', event.currentTarget.href);
    void show();
  });
}
addEventListener('popstate', show);
addEventListener('pagehide', clearSession);
addEventListener('pageshow', event => { if (event.persisted) void show(); });
addEventListener('focus', async () => {
  const active = session;
  if (!active) return;
  try {
    const response = await fetch('/api/auth/status', { cache: 'no-store' });
    const role = response.ok ? (await response.json()).role : 'none';
    if (session === active && role !== 'admin') {
      clearSession();
      location.replace(role === 'gallery' ? '/' : '/login');
    }
  } catch (error) { problem(error); }
});

byId('manage').addEventListener('click', () => management.showModal());
management.addEventListener('close', () => {
  byId('previous').value = '';
  byId('pairing').replaceChildren();
  deviceStatus.textContent = '';
});
preview.addEventListener('close', clearPreview);
byId('logout').addEventListener('click', async () => {
  clearSession();
  try {
    const response = await fetch('/api/auth/logout', { method: 'POST' });
    if (!response.ok) throw new Error('退出登录失败');
    location.assign('/login');
  } catch (error) { problem(error); }
});

byId('pair').addEventListener('click', async event => {
  const trigger = event.currentTarget;
  const pairing = byId('pairing');
  trigger.disabled = true;
  pairing.replaceChildren();
  deviceStatus.textContent = '正在生成配对码…';
  try {
    const { code, expiresAt } = await read('pairing', { method: 'POST' });
    if (!management.open) return;
    const codeNode = node('code', code);
    pairing.replaceChildren(codeNode, node('small', ' 到期时间 ' + formatter.format(expiresAt)), copy(code));
    deviceStatus.textContent = '';
  } catch (error) { problem(error); }
  finally { trigger.disabled = false; }
});

async function devices() {
  try {
    const { devices: rows } = await read('devices');
    const entries = rows.map(device => {
      const row = node('li');
      row.append(node('span', device.name + ' · ' + formatter.format(device.pairedAt)));
      if (device.revokedAt) row.append(node('small', ' 已撤销'));
      else row.append(button('撤销', async () => {
        if (!confirm(`撤销设备「${device.name}」的同步访问？`)) return;
        try {
          await api('devices/' + device.id, { method: 'DELETE' });
          await devices();
        } catch (error) { problem(error); }
      }));
      return row;
    });
    byId('device-list').replaceChildren(...(entries.length ? entries : [node('li', '暂无已配对设备')]));
  } catch (error) { problem(error); }
}
byId('devices').addEventListener('click', devices);

byId('rewrap').addEventListener('submit', async event => {
  event.preventDefault();
  const previous = byId('previous').value;
  byId('previous').value = '';
  const submit = event.submitter;
  submit.disabled = true;
  try {
    const { space, wrapped } = await read('key');
    const key = await recoverContentKey(space, wrapped, previous);
    await api('key', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ previousCipher: wrapped.cipher, key }),
    });
    announce('同步密钥已更新，可以生成配对码。');
    await show();
  } catch (error) {
    if (error.name === 'OperationError') announce('输入的原密码无法解开同步密钥。请核对上次加密密钥时使用的密码。');
    else problem(error);
  } finally { submit.disabled = false; }
});

void show();
