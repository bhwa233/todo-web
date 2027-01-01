'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Eye, Monitor, RefreshCw, RotateCcw, Search, Settings2, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  CLIPBOARD_KINDS,
  CLIPBOARD_KIND_LABELS,
  fetchClipboard,
  fetchImageBlobUrl,
  fetchNotes,
  unlockSession,
  type PaneClipboardItem,
  type PaneNote,
  type PaneTab,
} from '../api';
import { type PaneSession } from '../crypto';
import { ClipboardThumb } from './ClipboardThumb';
import { CopyButton } from './CopyButton';
import { DeviceManageDialog } from './DeviceManageDialog';
import { ImagePreviewDialog } from './ImagePreviewDialog';

const formatter = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'medium' });
const ALL_DEVICES_VALUE = '__all__';

interface PaneWorkspaceProps {
  initialTab: PaneTab;
}

export function PaneWorkspace({ initialTab }: PaneWorkspaceProps) {
  const [tab, setTab] = useState<PaneTab>(initialTab);
  const [notes, setNotes] = useState<PaneNote[] | null>(null);
  const [clipboard, setClipboard] = useState<PaneClipboardItem[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [progress, setProgress] = useState('正在解锁同步密钥…');
  const [error, setError] = useState<string | null>(null);

  // Notes filters
  const [noteQuery, setNoteQuery] = useState('');
  const [selectedLabel, setSelectedLabel] = useState('');

  // Clipboard filters
  const [clipQuery, setClipQuery] = useState('');
  const [selectedDevice, setSelectedDevice] = useState(ALL_DEVICES_VALUE);
  const [selectedKind, setSelectedKind] = useState('');

  // Dialogs
  const [manageOpen, setManageOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);

  // Mutable refs for session, caching, and abort control
  const sessionRef = useRef<PaneSession | null>(null);
  const notesCacheRef = useRef<PaneNote[] | null>(null);
  const clipboardCacheRef = useRef<PaneClipboardItem[] | null>(null);
  const thumbPromiseMapRef = useRef<Map<string, Promise<string>>>(new Map());
  const thumbUrlsRef = useRef<Set<string>>(new Set());
  const previewUrlRef = useRef<string | null>(null);
  const requestRef = useRef<AbortController | null>(null);
  const previewRequestRef = useRef<AbortController | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const revokePreviewUrl = useCallback(() => {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
    setPreviewUrl(null);
  }, []);

  const clearThumbnails = useCallback(() => {
    thumbPromiseMapRef.current.clear();
    for (const url of thumbUrlsRef.current) URL.revokeObjectURL(url);
    thumbUrlsRef.current.clear();
  }, []);

  const loadView = useCallback(
    async (targetTab: PaneTab, force = false) => {
      requestRef.current?.abort();
      const controller = new AbortController();
      requestRef.current = controller;
      const { signal } = controller;

      if (force) {
        if (targetTab === 'notes') {
          notesCacheRef.current = null;
          setNotes(null);
        } else {
          clipboardCacheRef.current = null;
          clearThumbnails();
          setClipboard(null);
        }
      }

      const cached = targetTab === 'notes' ? notesCacheRef.current : clipboardCacheRef.current;
      if (sessionRef.current && cached) {
        setError(null);
        setLoading(false);
        setProgress('');
        if (targetTab === 'notes') setNotes(cached as PaneNote[]);
        else setClipboard(cached as PaneClipboardItem[]);
        return;
      }

      setLoading(true);
      setError(null);
      setProgress(
        sessionRef.current
          ? targetTab === 'notes'
            ? '正在读取便签…'
            : '正在读取剪贴板…'
          : '正在解锁同步密钥…',
      );

      try {
        if (!sessionRef.current) {
          const unlocked = await unlockSession(signal);
          signal.throwIfAborted();
          sessionRef.current = unlocked;
        }
        const activeSession = sessionRef.current;
        if (targetTab === 'notes') {
          const data = await fetchNotes(activeSession, signal, count => {
            setProgress(`正在读取便签…（已加载 ${count} 条）`);
          });
          signal.throwIfAborted();
          notesCacheRef.current = data;
          setNotes(data);
        } else {
          const data = await fetchClipboard(activeSession, signal, count => {
            setProgress(`正在读取剪贴板…（已加载 ${count} 条）`);
          });
          signal.throwIfAborted();
          clipboardCacheRef.current = data;
          setClipboard(data);
        }
        setProgress('');
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          setError(err instanceof Error ? err.message : '读取同步数据失败');
          setProgress('');
        }
      } finally {
        if (requestRef.current === controller) {
          setLoading(false);
        }
      }
    },
    [clearThumbnails],
  );

  useEffect(() => {
    void loadView(tab);
  }, [tab, loadView]);

  // Sync browser back/forward navigation
  useEffect(() => {
    const onPopState = () => {
      const next: PaneTab = window.location.pathname.endsWith('/clipboard') ? 'clipboard' : 'notes';
      setTab(next);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Keyboard shortcuts: / focuses search, Escape clears active search
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        const active = document.activeElement;
        if (active === searchInputRef.current) {
          if (tab === 'notes' && noteQuery) {
            event.preventDefault();
            setNoteQuery('');
          } else if (tab === 'clipboard' && clipQuery) {
            event.preventDefault();
            setClipQuery('');
          }
        }
        return;
      }
      if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        if (manageOpen || previewOpen) return;
        const active = document.activeElement as HTMLElement | null;
        if (
          active &&
          (active.tagName === 'INPUT' ||
            active.tagName === 'TEXTAREA' ||
            active.tagName === 'SELECT' ||
            active.isContentEditable)
        ) {
          return;
        }
        if (searchInputRef.current) {
          event.preventDefault();
          searchInputRef.current.focus();
          searchInputRef.current.select();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [tab, noteQuery, clipQuery, manageOpen, previewOpen]);

  // Cleanup blob URLs and requests on unmount
  useEffect(() => {
    return () => {
      requestRef.current?.abort();
      previewRequestRef.current?.abort();
      revokePreviewUrl();
      clearThumbnails();
    };
  }, [revokePreviewUrl, clearThumbnails]);

  const handleTabChange = (value: string) => {
    const next: PaneTab = value === 'clipboard' ? 'clipboard' : 'notes';
    if (next === tab) return;
    window.history.pushState(null, '', `/pane/${next}`);
    setTab(next);
  };

  const loadThumbnail = useCallback(async (objectId: string): Promise<string> => {
    const activeSession = sessionRef.current;
    if (!activeSession) throw new Error('同步会话未就绪');
    const existing = thumbPromiseMapRef.current.get(objectId);
    if (existing) return existing;
    const promise = fetchImageBlobUrl(activeSession, objectId, 'thumbnail')
      .then(url => {
        thumbUrlsRef.current.add(url);
        return url;
      })
      .catch(err => {
        thumbPromiseMapRef.current.delete(objectId);
        throw err;
      });
    thumbPromiseMapRef.current.set(objectId, promise);
    return promise;
  }, []);

  const handleOpenPreview = useCallback(
    async (objectId: string) => {
      const activeSession = sessionRef.current;
      if (!activeSession) return;
      previewRequestRef.current?.abort();
      const controller = new AbortController();
      previewRequestRef.current = controller;

      revokePreviewUrl();
      setPreviewError(null);
      setPreviewLoading(true);
      setPreviewOpen(true);

      try {
        const url = await fetchImageBlobUrl(activeSession, objectId, 'original', controller.signal);
        controller.signal.throwIfAborted();
        previewUrlRef.current = url;
        setPreviewUrl(url);
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          setPreviewError(err instanceof Error ? err.message : '加载原图失败');
        }
      } finally {
        if (previewRequestRef.current === controller) {
          setPreviewLoading(false);
        }
      }
    },
    [revokePreviewUrl],
  );

  const handlePreviewOpenChange = (open: boolean) => {
    setPreviewOpen(open);
    if (!open) {
      previewRequestRef.current?.abort();
      revokePreviewUrl();
      setPreviewError(null);
      setPreviewLoading(false);
    }
  };

  // Notes derived data
  const noteLabelCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const note of notes ?? []) {
      for (const label of note.labels) counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  }, [notes]);

  const filteredNotes = useMemo(() => {
    const list = notes ?? [];
    const terms = noteQuery.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    return list.filter(note => {
      if (selectedLabel && !note.labels.includes(selectedLabel)) return false;
      if (terms.length) {
        const haystack = [note.title, note.body, ...note.labels].filter(Boolean).join('\n').toLocaleLowerCase();
        if (!terms.every(term => haystack.includes(term))) return false;
      }
      return true;
    });
  }, [notes, noteQuery, selectedLabel]);

  // Clipboard derived data
  const clipboardDeviceCounts = useMemo(() => {
    const counts = new Map<string, { key: string; label: string; count: number }>();
    for (const item of clipboard ?? []) {
      const existing = counts.get(item.deviceKey);
      if (existing) existing.count += 1;
      else counts.set(item.deviceKey, { key: item.deviceKey, label: item.deviceLabel, count: 1 });
    }
    return Array.from(counts.values()).sort((a, b) => b.count - a.count);
  }, [clipboard]);

  const clipboardKindCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of clipboard ?? []) {
      counts.set(item.kind, (counts.get(item.kind) ?? 0) + 1);
    }
    const ordered: Array<{ kind: string; label: string; count: number }> = [];
    for (const [kind, label] of CLIPBOARD_KINDS) {
      const count = counts.get(kind);
      if (count) ordered.push({ kind, label, count });
    }
    for (const [kind, count] of counts) {
      if (!(kind in CLIPBOARD_KIND_LABELS)) ordered.push({ kind, label: kind, count });
    }
    return ordered;
  }, [clipboard]);

  const filteredClipboard = useMemo(() => {
    const list = clipboard ?? [];
    const terms = clipQuery.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    return list.filter(item => {
      if (selectedDevice !== ALL_DEVICES_VALUE && item.deviceKey !== selectedDevice) return false;
      if (selectedKind && item.kind !== selectedKind) return false;
      if (terms.length) {
        const haystack = [item.text, item.source, item.deviceLabel, item.kindLabel]
          .filter(Boolean)
          .join('\n')
          .toLocaleLowerCase();
        if (!terms.every(term => haystack.includes(term))) return false;
      }
      return true;
    });
  }, [clipboard, clipQuery, selectedDevice, selectedKind]);

  const noteFiltered = Boolean(noteQuery.trim() || selectedLabel);
  const clipFiltered = Boolean(clipQuery.trim() || selectedDevice !== ALL_DEVICES_VALUE || selectedKind);

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-5 space-y-5">
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs value={tab} onValueChange={handleTabChange}>
          <TabsList>
            <TabsTrigger value="notes">便签</TabsTrigger>
            <TabsTrigger value="clipboard">剪贴板</TabsTrigger>
          </TabsList>
        </Tabs>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={loading}
            onClick={() => void loadView(tab, true)}
            className="gap-1.5"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            刷新
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setManageOpen(true)}
            className="gap-1.5"
          >
            <Settings2 className="h-4 w-4" />
            设备与密钥
          </Button>
        </div>
      </div>

      {/* Error State */}
      {error && (
        <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          {error}
        </div>
      )}

      {/* Loading State */}
      {loading && (
        <div className="space-y-3">
          {progress && <p className="text-sm text-muted-foreground">{progress}</p>}
          <div className="space-y-3">
            {[0, 1, 2].map(index => (
              <Card key={index}>
                <CardHeader className="pb-2">
                  <Skeleton className="h-5 w-48" />
                </CardHeader>
                <CardContent className="space-y-2">
                  <Skeleton className="h-4 w-full" />
                  <Skeleton className="h-4 w-2/3" />
                </CardContent>
              </Card>
            ))}
          </div>
        </div>
      )}

      {/* Notes View */}
      {!loading && !error && tab === 'notes' && notes && (
        <div className="space-y-4">
          {notes.length > 0 && (
            <div className="space-y-3">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  ref={searchInputRef}
                  type="search"
                  value={noteQuery}
                  onChange={event => setNoteQuery(event.target.value)}
                  placeholder="搜索便签标题、正文或标签（按 / 聚焦）"
                  aria-label="搜索便签"
                  className="pl-9 pr-9"
                />
                {noteQuery && (
                  <button
                    type="button"
                    aria-label="清空搜索"
                    onClick={() => setNoteQuery('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                {noteLabelCounts.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="按分类或标签筛选">
                    <Button
                      type="button"
                      size="sm"
                      variant={selectedLabel === '' ? 'default' : 'outline'}
                      className="h-7 rounded-full px-3 text-xs"
                      onClick={() => setSelectedLabel('')}
                    >
                      全部 ({notes.length})
                    </Button>
                    {noteLabelCounts.map(([label, count]) => (
                      <Button
                        key={label}
                        type="button"
                        size="sm"
                        variant={selectedLabel === label ? 'default' : 'outline'}
                        className="h-7 rounded-full px-3 text-xs"
                        onClick={() => setSelectedLabel(label)}
                      >
                        {label} ({count})
                      </Button>
                    ))}
                  </div>
                )}

                <div className="ml-auto flex items-center gap-2">
                  <span className="text-xs text-muted-foreground">
                    {noteFiltered ? `匹配 ${filteredNotes.length} / ${notes.length} 条` : `共 ${notes.length} 条`}
                  </span>
                  {noteFiltered && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 gap-1 px-2 text-xs"
                      onClick={() => {
                        setNoteQuery('');
                        setSelectedLabel('');
                      }}
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      重置筛选
                    </Button>
                  )}
                </div>
              </div>
            </div>
          )}

          {notes.length === 0 ? (
            <p className="py-12 text-center text-sm text-muted-foreground">暂无便签</p>
          ) : filteredNotes.length === 0 ? (
            <p className="py-12 text-center text-sm text-muted-foreground">没有匹配的便签</p>
          ) : (
            <div className="space-y-3">
              {filteredNotes.map(note => (
                <Card key={note.id} className="transition-colors hover:border-ring/40">
                  <CardHeader className="pb-2">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1.5">
                        <CardTitle className="text-base font-semibold leading-snug break-words">
                          {note.title || '无标题'}
                        </CardTitle>
                        {note.labels.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            {note.labels.map(label => (
                              <Badge
                                key={label}
                                variant={selectedLabel === label ? 'default' : 'secondary'}
                                className="cursor-pointer font-normal"
                                onClick={() => setSelectedLabel(prev => (prev === label ? '' : label))}
                              >
                                {label}
                              </Badge>
                            ))}
                          </div>
                        )}
                      </div>
                      <CopyButton text={note.body} />
                    </div>
                  </CardHeader>
                  <CardContent>
                    <pre className="whitespace-pre-wrap break-words font-sans text-sm leading-relaxed text-foreground/90">
                      {note.body}
                    </pre>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Clipboard View */}
      {!loading && !error && tab === 'clipboard' && clipboard && (
        <div className="space-y-4">
          {clipboard.length > 0 && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-[minmax(0,1fr)_13rem]">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    ref={searchInputRef}
                    type="search"
                    value={clipQuery}
                    onChange={event => setClipQuery(event.target.value)}
                    placeholder="搜索剪贴板内容、来源应用或设备（按 / 聚焦）"
                    aria-label="搜索剪贴板"
                    className="pl-9 pr-9"
                  />
                  {clipQuery && (
                    <button
                      type="button"
                      aria-label="清空搜索"
                      onClick={() => setClipQuery('')}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>

                <Select value={selectedDevice} onValueChange={setSelectedDevice}>
                  <SelectTrigger aria-label="按来源设备筛选">
                    <SelectValue placeholder="全部设备" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALL_DEVICES_VALUE}>全部设备 ({clipboard.length})</SelectItem>
                    {clipboardDeviceCounts.map(item => (
                      <SelectItem key={item.key} value={item.key}>
                        {item.label} ({item.count})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="按内容类型筛选">
                  <Button
                    type="button"
                    size="sm"
                    variant={selectedKind === '' ? 'default' : 'outline'}
                    className="h-7 rounded-full px-3 text-xs"
                    onClick={() => setSelectedKind('')}
                  >
                    全部 ({clipboard.length})
                  </Button>
                  {clipboardKindCounts.map(item => (
                    <Button
                      key={item.kind}
                      type="button"
                      size="sm"
                      variant={selectedKind === item.kind ? 'default' : 'outline'}
                      className="h-7 rounded-full px-3 text-xs"
                      onClick={() => setSelectedKind(item.kind)}
                    >
                      {item.label} ({item.count})
                    </Button>
                  ))}
                </div>

                <div className="ml-auto flex items-center gap-2">
                  <span className="text-xs text-muted-foreground">
                    {clipFiltered
                      ? `匹配 ${filteredClipboard.length} / ${clipboard.length} 条`
                      : `共 ${clipboard.length} 条`}
                  </span>
                  {clipFiltered && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 gap-1 px-2 text-xs"
                      onClick={() => {
                        setClipQuery('');
                        setSelectedDevice(ALL_DEVICES_VALUE);
                        setSelectedKind('');
                      }}
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      重置筛选
                    </Button>
                  )}
                </div>
              </div>
            </div>
          )}

          {clipboard.length === 0 ? (
            <p className="py-12 text-center text-sm text-muted-foreground">暂无剪贴板记录</p>
          ) : filteredClipboard.length === 0 ? (
            <p className="py-12 text-center text-sm text-muted-foreground">没有匹配的剪贴板记录</p>
          ) : (
            <div className="space-y-3">
              {filteredClipboard.map(item => (
                <Card key={item.id} className="transition-colors hover:border-ring/40">
                  <CardHeader className="pb-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <Badge
                          variant={item.deviceRevoked ? 'secondary' : 'default'}
                          className="gap-1 font-normal"
                          title={`来源设备：${item.deviceLabel}`}
                        >
                          <Monitor className="h-3 w-3" />
                          {item.deviceLabel}
                        </Badge>
                        <Badge variant="outline" className="font-normal text-muted-foreground">
                          {item.kindLabel}
                        </Badge>
                        <span className="text-xs text-muted-foreground">
                          {[formatter.format(item.copiedAt), item.source].filter(Boolean).join(' · ')}
                        </span>
                      </div>

                      {item.objectId ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-8 gap-1.5 text-xs shrink-0"
                          onClick={() => void handleOpenPreview(item.objectId!)}
                        >
                          <Eye className="h-3.5 w-3.5" />
                          查看原图
                        </Button>
                      ) : (
                        <CopyButton text={item.text} />
                      )}
                    </div>
                  </CardHeader>
                  <CardContent>
                    {item.objectId ? (
                      <ClipboardThumb
                        objectId={item.objectId}
                        loadThumbnail={loadThumbnail}
                        onPreview={id => void handleOpenPreview(id)}
                      />
                    ) : (
                      <pre className="whitespace-pre-wrap break-words font-sans text-sm leading-relaxed text-foreground/90">
                        {item.text}
                      </pre>
                    )}
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Dialogs */}
      <DeviceManageDialog
        open={manageOpen}
        onOpenChange={setManageOpen}
        onDevicesChanged={() => {
          clipboardCacheRef.current = null;
          clearThumbnails();
          if (tab === 'clipboard') void loadView('clipboard', true);
        }}
        onKeyRewrapped={() => {
          notesCacheRef.current = null;
          clipboardCacheRef.current = null;
          clearThumbnails();
          sessionRef.current = null;
          void loadView(tab, true);
        }}
      />

      <ImagePreviewDialog
        open={previewOpen}
        loading={previewLoading}
        url={previewUrl}
        error={previewError}
        onOpenChange={handlePreviewOpenChange}
      />
    </div>
  );
}
