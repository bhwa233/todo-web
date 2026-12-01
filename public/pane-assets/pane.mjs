import { decrypt, decryptJson, importContentKey, recoverContentKey } from './crypto.mjs';

const byId = id => document.getElementById(id);
const content = byId('content');
const status = byId('status');
const management = byId('management');
const deviceStatus = byId('device-status');
const preview = byId('preview');
const refreshButton = byId('refresh');
const urls = new Set();
const thumbnailCache = new Map();
const cache = { notes: null, clipboard: null };
const formatter = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'medium' });
let session;
let request;
let thumbnailObserver;
let previewUrl;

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
  if (previewUrl) {
    URL.revokeObjectURL(previewUrl);
    previewUrl = undefined;
  }
  image.removeAttribute('src');
  preview.querySelector('a').removeAttribute('href');
}

function clearClipboardCache() {
  cache.clipboard = null;
  thumbnailCache.clear();
  for (const url of urls) URL.revokeObjectURL(url);
  urls.clear();
}

function clearView() {
  request?.abort();
  thumbnailObserver?.disconnect();
  thumbnailObserver = undefined;
  if (preview.open) preview.close();
  clearPreview();
  content.replaceChildren();
}

function clearSession() {
  session = undefined;
  clearView();
  cache.notes = null;
  clearClipboardCache();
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

function svgIcon(name) {
  const namespace = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(namespace, 'svg');
  const use = document.createElementNS(namespace, 'use');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'icon');
  use.setAttribute('href', `/pane-assets/icons.svg#${name}`);
  svg.append(use);
  return svg;
}

function copy(text) {
  let timer;
  const control = button('', async () => {
    try {
      await navigator.clipboard.writeText(text);
      clearTimeout(timer);
      control.classList.add('copied');
      control.replaceChildren(svgIcon('check'), node('span', '已复制'));
      timer = setTimeout(() => {
        control.classList.remove('copied');
        control.replaceChildren(svgIcon('copy'), node('span', '复制'));
      }, 1500);
    } catch (error) { problem(error); }
  });
  control.replaceChildren(svgIcon('copy'), node('span', '复制'));
  return control;
}

async function fetchNotes(active, signal) {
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
    status.textContent = `正在读取便签…（已加载 ${notes.size} 条）`;
  } while (more);
  signal.throwIfAborted();
  return Array.from(notes.values())
    .filter(note => !note.recycled && note.content)
    .sort((a, b) => b.version - a.version)
    .map(note => ({
      ...note,
      labels: Array.from(new Set([note.category, ...(note.tags ?? [])].filter(Boolean))),
    }));
}

async function loadNotes(active, signal, force = false) {
  if (force || !cache.notes) cache.notes = await fetchNotes(active, signal);
  const list = cache.notes;
  if (!list.length) {
    const results = node('div');
    results.className = 'entry-list';
    results.append(empty('暂无便签'));
    content.replaceChildren(results);
    return;
  }

  const labelCounts = new Map();
  for (const note of list) {
    for (const label of note.labels) labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
  }

  const filters = node('div');
  filters.className = 'view-filters';

  const search = node('input');
  search.type = 'search';
  search.placeholder = '搜索便签标题、正文或标签（按 / 聚焦）';
  search.setAttribute('aria-label', '搜索便签');
  search.dataset.paneSearch = 'true';
  filters.append(search);

  const filterBar = node('div');
  filterBar.className = 'filter-bar';

  let selectedLabel = '';
  const chipButtons = [];
  function syncChips() {
    for (const item of chipButtons) item.setAttribute('aria-pressed', String(item.dataset.label === selectedLabel));
  }

  if (labelCounts.size) {
    const chips = node('div');
    chips.className = 'filter-chips';
    chips.setAttribute('role', 'group');
    chips.setAttribute('aria-label', '按分类或标签筛选');
    function addChip(labelValue, text, count) {
      const chip = node('button', `${text} (${count})`);
      chip.type = 'button';
      chip.className = 'filter-chip';
      chip.dataset.label = labelValue;
      chip.setAttribute('aria-pressed', String(labelValue === selectedLabel));
      chip.addEventListener('click', () => {
        selectedLabel = labelValue;
        syncChips();
        render();
      });
      chipButtons.push(chip);
      chips.append(chip);
    }
    addChip('', '全部', list.length);
    const sortedLabels = Array.from(labelCounts.entries()).sort((a, b) => b[1] - a[1]);
    for (const [label, count] of sortedLabels) addChip(label, label, count);
    filterBar.append(chips);
  }

  const filterMeta = node('div');
  filterMeta.className = 'filter-meta';
  const summary = node('small');
  summary.className = 'filter-summary';
  const reset = button('重置筛选', () => {
    search.value = '';
    selectedLabel = '';
    syncChips();
    render();
  });
  reset.hidden = true;
  filterMeta.append(summary, reset);
  filterBar.append(filterMeta);
  filters.append(filterBar);

  const results = node('div');
  results.className = 'entry-list';

  function render() {
    const terms = search.value.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    const filtered = list.filter(note => {
      if (selectedLabel && !note.labels.includes(selectedLabel)) return false;
      if (terms.length) {
        const haystack = [note.content.Title, note.content.Body, ...note.labels]
          .filter(Boolean).join('\n').toLocaleLowerCase();
        if (!terms.every(term => haystack.includes(term))) return false;
      }
      return true;
    });

    const isFiltered = Boolean(terms.length || selectedLabel);
    summary.textContent = isFiltered ? `匹配 ${filtered.length} / ${list.length} 条` : `共 ${list.length} 条`;
    reset.hidden = !isFiltered;

    const rows = filtered.map(note => {
      const { Title: title, Body: body } = note.content;
      const row = node('article');
      const top = node('div');
      top.className = 'toolbar';
      top.append(node('h2', title || '无标题'), copy(body));
      row.append(top);
      if (note.labels.length) {
        const labelGroup = node('div');
        labelGroup.className = 'entry-labels';
        for (const label of note.labels) {
          const pill = node('button', label);
          pill.type = 'button';
          pill.className = label === selectedLabel ? 'badge badge-label badge-active' : 'badge badge-label';
          pill.title = label === selectedLabel ? '点击取消筛选' : `按「${label}」筛选`;
          pill.addEventListener('click', () => {
            selectedLabel = selectedLabel === label ? '' : label;
            syncChips();
            render();
          });
          labelGroup.append(pill);
        }
        row.append(labelGroup);
      }
      row.append(node('pre', body));
      return row;
    });
    results.replaceChildren(...(rows.length ? rows : [empty('没有匹配的便签')]));
  }

  search.addEventListener('input', render);
  content.replaceChildren(filters, results);
  render();
}

async function imageUrl(active, id, variant, signal) {
  const response = await api(`images/${id}/${variant}`, { signal });
  const image = await decrypt(active, new Uint8Array(await response.arrayBuffer()), 'image', id, variant);
  signal.throwIfAborted();
  const url = URL.createObjectURL(new Blob([image], { type: 'image/png' }));
  if (variant === 'thumbnail') urls.add(url);
  return url;
}

async function openPreview(active, id, signal) {
  clearPreview();
  const url = await imageUrl(active, id, 'original', signal);
  clearPreview();
  previewUrl = url;
  preview.querySelector('img').src = url;
  preview.querySelector('a').href = url;
  if (!preview.open) preview.showModal();
}

const clipboardKinds = [
  ['Text', '文本'],
  ['Code', '代码'],
  ['Link', '链接'],
  ['Color', '颜色'],
  ['Image', '图片'],
];
const clipboardKindLabels = Object.fromEntries(clipboardKinds);

async function fetchClipboard(active, signal) {
  let cursor = '';
  let more;
  const rawList = [];
  const devicesPromise = read('devices', { signal }).catch(() => ({ devices: [] }));
  do {
    const page = await read('clipboard' + cursor, { signal });
    more = page.more;
    rawList.push(...await Promise.all(page.entries.map(async row => ({
      ...row, value: await decryptJson(active, row.cipher, 'clipboard', row.id, ''),
    }))));
    status.textContent = `正在读取剪贴板…（已加载 ${rawList.length} 条）`;
    const last = page.entries.at(-1);
    if (last) cursor = '?before=' + last.copiedAt + '&operation=' + last.operationId;
  } while (more);
  const { devices: deviceRows = [] } = await devicesPromise;
  signal.throwIfAborted();

  const deviceMap = new Map(deviceRows.map(device => [device.id, device]));
  return rawList.map(row => {
    const deviceId = row.deviceId ?? '';
    const device = deviceMap.get(deviceId);
    const deviceName = device?.name || '未知设备';
    const deviceRevoked = Boolean(device?.revokedAt);
    const deviceLabel = deviceRevoked ? `${deviceName}（已撤销）` : deviceName;
    const deviceKey = deviceId || '__unknown__';
    const kind = row.value.Kind || (row.objectId ? 'Image' : 'Text');
    const kindLabel = clipboardKindLabels[kind] ?? kind;
    return { ...row, deviceKey, deviceName, deviceRevoked, deviceLabel, kind, kindLabel };
  });
}

async function loadClipboard(active, signal, force = false) {
  if (force || !cache.clipboard) cache.clipboard = await fetchClipboard(active, signal);
  const list = cache.clipboard;

  if (!list.length) {
    const entries = node('div');
    entries.className = 'entry-list';
    entries.append(empty('暂无剪贴板记录'));
    content.replaceChildren(entries);
    return;
  }

  const deviceCounts = new Map();
  const kindCounts = new Map();
  for (const row of list) {
    const existing = deviceCounts.get(row.deviceKey);
    if (existing) existing.count += 1;
    else deviceCounts.set(row.deviceKey, { key: row.deviceKey, label: row.deviceLabel, count: 1 });
    kindCounts.set(row.kind, (kindCounts.get(row.kind) ?? 0) + 1);
  }

  const filters = node('div');
  filters.className = 'view-filters';

  const filterRow = node('div');
  filterRow.className = 'filter-row';

  const search = node('input');
  search.type = 'search';
  search.placeholder = '搜索剪贴板内容、来源应用或设备（按 / 聚焦）';
  search.setAttribute('aria-label', '搜索剪贴板');
  search.dataset.paneSearch = 'true';

  const deviceSelect = node('select');
  deviceSelect.className = 'filter-select';
  deviceSelect.setAttribute('aria-label', '按来源设备筛选');
  const allDeviceOption = node('option', `全部设备 (${list.length})`);
  allDeviceOption.value = '';
  deviceSelect.append(allDeviceOption);
  const sortedDevices = Array.from(deviceCounts.values()).sort((a, b) => b.count - a.count);
  for (const item of sortedDevices) {
    const option = node('option', `${item.label} (${item.count})`);
    option.value = item.key;
    deviceSelect.append(option);
  }
  filterRow.append(search, deviceSelect);

  const filterBar = node('div');
  filterBar.className = 'filter-bar';

  const chips = node('div');
  chips.className = 'filter-chips';
  chips.setAttribute('role', 'group');
  chips.setAttribute('aria-label', '按内容类型筛选');

  let selectedKind = '';
  const chipButtons = [];
  function addChip(kindValue, label, count) {
    const chip = node('button', `${label} (${count})`);
    chip.type = 'button';
    chip.className = 'filter-chip';
    chip.dataset.kind = kindValue;
    chip.setAttribute('aria-pressed', String(kindValue === selectedKind));
    chip.addEventListener('click', () => {
      selectedKind = kindValue;
      for (const item of chipButtons) item.setAttribute('aria-pressed', String(item.dataset.kind === selectedKind));
      render();
    });
    chipButtons.push(chip);
    chips.append(chip);
  }
  addChip('', '全部', list.length);
  for (const [kind, label] of clipboardKinds) {
    const count = kindCounts.get(kind);
    if (count) addChip(kind, label, count);
  }
  for (const [kind, count] of kindCounts) {
    if (!(kind in clipboardKindLabels)) addChip(kind, kind, count);
  }

  const filterMeta = node('div');
  filterMeta.className = 'filter-meta';
  const summary = node('small');
  summary.className = 'filter-summary';
  const reset = button('重置筛选', () => {
    search.value = '';
    deviceSelect.value = '';
    selectedKind = '';
    for (const item of chipButtons) item.setAttribute('aria-pressed', String(item.dataset.kind === ''));
    render();
  });
  reset.hidden = true;
  filterMeta.append(summary, reset);

  filterBar.append(chips, filterMeta);
  filters.append(filterRow, filterBar);

  const entries = node('div');
  entries.className = 'entry-list';

  function loadThumbnail(objectId) {
    if (!thumbnailCache.has(objectId)) {
      const promise = imageUrl(active, objectId, 'thumbnail', signal).catch(error => {
        thumbnailCache.delete(objectId);
        throw error;
      });
      thumbnailCache.set(objectId, promise);
    }
    return thumbnailCache.get(objectId);
  }

  function render() {
    thumbnailObserver?.disconnect();
    const terms = search.value.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    const selectedDevice = deviceSelect.value;
    const filtered = list.filter(row => {
      if (selectedDevice && row.deviceKey !== selectedDevice) return false;
      if (selectedKind && row.kind !== selectedKind) return false;
      if (terms.length) {
        const haystack = [row.value.Text, row.value.Source, row.deviceLabel, row.kindLabel]
          .filter(Boolean).join('\n').toLocaleLowerCase();
        if (!terms.every(term => haystack.includes(term))) return false;
      }
      return true;
    });

    const isFiltered = Boolean(terms.length || selectedDevice || selectedKind);
    summary.textContent = isFiltered ? `匹配 ${filtered.length} / ${list.length} 条` : `共 ${list.length} 条`;
    reset.hidden = !isFiltered;

    const images = new Map();
    thumbnailObserver = new IntersectionObserver(items => {
      for (const item of items) {
        if (!item.isIntersecting) continue;
        thumbnailObserver?.unobserve(item.target);
        loadThumbnail(images.get(item.target))
          .then(url => { item.target.src = url; }, problem);
      }
    });

    const rows = filtered.map(row => {
      const article = node('article');
      const top = node('div');
      top.className = 'toolbar';

      const meta = node('div');
      meta.className = 'entry-meta';

      const deviceBadge = node('span');
      deviceBadge.className = row.deviceRevoked ? 'badge badge-device badge-revoked' : 'badge badge-device';
      deviceBadge.title = `来源设备：${row.deviceLabel}`;
      deviceBadge.append(svgIcon('monitor'), node('span', row.deviceLabel));

      const kindBadge = node('span', row.kindLabel);
      kindBadge.className = 'badge badge-kind';

      const details = node('small', [formatter.format(row.copiedAt), row.value.Source].filter(Boolean).join(' · '));
      meta.append(deviceBadge, kindBadge, details);
      top.append(meta);
      article.append(top);

      if (row.objectId) {
        const triggerPreview = () => openPreview(active, row.objectId, signal).catch(problem);
        const image = node('img');
        image.alt = '剪贴板缩略图，点击查看原图';
        image.title = '点击查看原图';
        image.className = 'thumb';
        image.tabIndex = 0;
        image.setAttribute('role', 'button');
        image.addEventListener('click', triggerPreview);
        image.addEventListener('keydown', event => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            triggerPreview();
          }
        });
        images.set(image, row.objectId);
        thumbnailObserver.observe(image);
        const open = button('查看原图', triggerPreview);
        top.append(open);
        article.append(image);
      } else {
        top.append(copy(row.value.Text ?? ''));
        article.append(node('pre', row.value.Text ?? ''));
      }
      return article;
    });

    entries.replaceChildren(...(rows.length ? rows : [empty('没有匹配的剪贴板记录')]));
  }

  search.addEventListener('input', render);
  deviceSelect.addEventListener('change', render);
  content.replaceChildren(filters, entries);
  render();
}

function empty(text) {
  const element = node('p', text);
  element.className = 'empty';
  return element;
}

async function show({ force = false } = {}) {
  selectTab();
  clearView();
  const current = viewed();
  if (force) {
    if (current === 'notes') cache.notes = null;
    else clearClipboardCache();
  }
  const hasCache = Boolean(session && cache[current]);
  request = new AbortController();
  const { signal } = request;
  const load = current === 'notes' ? loadNotes : loadClipboard;
  refreshButton.disabled = !hasCache;
  if (!hasCache) status.textContent = session ? (current === 'notes' ? '正在读取便签…' : '正在读取剪贴板…') : '正在解锁同步密钥…';
  try {
    if (!session) {
      const key = await importContentKey(await read('unlock', { method: 'POST', signal }));
      signal.throwIfAborted();
      session = key;
    }
    content.hidden = false;
    await load(session, signal, force);
    signal.throwIfAborted();
    status.textContent = '';
  } catch (error) { problem(error); }
  finally {
    if (request?.signal === signal) refreshButton.disabled = false;
  }
}

for (const id of ['notes', 'clipboard']) {
  byId(id).addEventListener('click', event => {
    if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    history.pushState(null, '', event.currentTarget.href);
    void show();
  });
}
refreshButton.addEventListener('click', () => { void show({ force: true }); });
addEventListener('popstate', () => { void show(); });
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

const headerMenus = Array.from(document.querySelectorAll('.header-menu'));
for (const menu of headerMenus) {
  menu.addEventListener('toggle', () => {
    if (!menu.open) return;
    for (const other of headerMenus) {
      if (other !== menu) other.open = false;
    }
  });
}
document.addEventListener('click', event => {
  for (const menu of headerMenus) {
    if (menu.open && !menu.contains(event.target)) menu.open = false;
  }
});

for (const dialog of [management, preview]) {
  dialog.addEventListener('click', event => {
    if (event.target === dialog) dialog.close();
  });
}

document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    for (const menu of headerMenus) menu.open = false;
    const active = document.activeElement;
    if (active?.matches?.('[data-pane-search]') && active.value) {
      event.preventDefault();
      active.value = '';
      active.dispatchEvent(new Event('input', { bubbles: true }));
    }
    return;
  }
  if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey) {
    if (management.open || preview.open) return;
    const active = document.activeElement;
    if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.tagName === 'SELECT' || active.isContentEditable)) return;
    const searchInput = content.querySelector('[data-pane-search]');
    if (searchInput) {
      event.preventDefault();
      searchInput.focus();
      searchInput.select();
    }
  }
});

byId('manage').addEventListener('click', () => {
  management.showModal();
  void devices();
});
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
          clearClipboardCache();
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
    cache.notes = null;
    clearClipboardCache();
    announce('同步密钥已更新，可以生成配对码。');
    await show({ force: true });
  } catch (error) {
    if (error.name === 'OperationError') announce('输入的原密码无法解开同步密钥。请核对上次加密密钥时使用的密码。');
    else problem(error);
  } finally { submit.disabled = false; }
});

void show();
