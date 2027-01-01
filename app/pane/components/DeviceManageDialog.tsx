'use client';

import { useCallback, useEffect, useState } from 'react';
import { ChevronDown, KeyRound, Laptop, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Separator } from '@/components/ui/separator';
import { createPairing, fetchDevices, fetchKeyEnvelope, revokeDevice, rewrapKey, type PaneDevice } from '../api';
import { recoverContentKey } from '../crypto';
import { CopyButton } from './CopyButton';

const formatter = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'medium' });

interface DeviceManageDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDevicesChanged: () => void;
  onKeyRewrapped: () => void;
}

export function DeviceManageDialog({
  open,
  onOpenChange,
  onDevicesChanged,
  onKeyRewrapped,
}: DeviceManageDialogProps) {
  const [devices, setDevices] = useState<PaneDevice[]>([]);
  const [loadingDevices, setLoadingDevices] = useState(false);
  const [pairing, setPairing] = useState<{ code: string; expiresAt: number } | null>(null);
  const [pairingBusy, setPairingBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [statusError, setStatusError] = useState<string>('');
  const [rewrapOpen, setRewrapOpen] = useState(false);
  const [previousPassword, setPreviousPassword] = useState('');
  const [rewrapBusy, setRewrapBusy] = useState(false);

  const loadDevices = useCallback(async () => {
    setLoadingDevices(true);
    setStatusError('');
    try {
      const list = await fetchDevices();
      setDevices(list);
    } catch (error) {
      if ((error as Error).name !== 'AbortError') {
        setStatusError(error instanceof Error ? error.message : '加载设备失败');
      }
    } finally {
      setLoadingDevices(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      void loadDevices();
    } else {
      setPairing(null);
      setPreviousPassword('');
      setStatusMessage('');
      setStatusError('');
      setRewrapOpen(false);
    }
  }, [open, loadDevices]);

  const handleGeneratePairing = async () => {
    setPairingBusy(true);
    setPairing(null);
    setStatusError('');
    setStatusMessage('正在生成配对码…');
    try {
      const result = await createPairing();
      setPairing(result);
      setStatusMessage('');
    } catch (error) {
      setStatusMessage('');
      setStatusError(error instanceof Error ? error.message : '生成配对码失败');
    } finally {
      setPairingBusy(false);
    }
  };

  const handleRevoke = async (device: PaneDevice) => {
    if (!window.confirm(`撤销设备「${device.name}」的同步访问？`)) return;
    setStatusError('');
    try {
      await revokeDevice(device.id);
      onDevicesChanged();
      await loadDevices();
    } catch (error) {
      setStatusError(error instanceof Error ? error.message : '撤销设备失败');
    }
  };

  const handleRewrap = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!previousPassword) return;
    const password = previousPassword;
    setPreviousPassword('');
    setRewrapBusy(true);
    setStatusError('');
    setStatusMessage('');
    try {
      const { space, wrapped } = await fetchKeyEnvelope();
      const key = await recoverContentKey(space, wrapped, password);
      await rewrapKey(wrapped.cipher, key);
      setStatusMessage('同步密钥已更新，可以生成配对码。');
      onKeyRewrapped();
    } catch (error) {
      if ((error as Error).name === 'OperationError') {
        setStatusError('输入的原密码无法解开同步密钥。请核对上次加密密钥时使用的密码。');
      } else {
        setStatusError(error instanceof Error ? error.message : '更新同步密钥失败');
      }
    } finally {
      setRewrapBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>设备与密钥</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" onClick={handleGeneratePairing} disabled={pairingBusy} className="gap-1.5">
              <Plus className="h-4 w-4" />
              生成配对码
            </Button>
            <Button type="button" variant="outline" onClick={() => void loadDevices()} disabled={loadingDevices} className="gap-1.5">
              <RefreshCw className={`h-4 w-4 ${loadingDevices ? 'animate-spin' : ''}`} />
              刷新设备
            </Button>
          </div>

          {pairing && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/40 px-3 py-2.5">
              <div className="space-y-0.5">
                <div className="font-mono text-xl font-semibold tracking-widest tabular-nums">{pairing.code}</div>
                <div className="text-xs text-muted-foreground">到期时间 {formatter.format(pairing.expiresAt)}</div>
              </div>
              <CopyButton text={pairing.code} />
            </div>
          )}

          {statusMessage && <p className="text-sm text-muted-foreground">{statusMessage}</p>}
          {statusError && (
            <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {statusError}
            </p>
          )}

          <div className="space-y-2">
            <div className="text-xs font-medium text-muted-foreground">已配对设备</div>
            {devices.length === 0 ? (
              <p className="rounded-md border border-dashed py-4 text-center text-sm text-muted-foreground">
                {loadingDevices ? '正在读取设备…' : '暂无已配对设备'}
              </p>
            ) : (
              <ul className="divide-y rounded-lg border">
                {devices.map(device => (
                  <li key={device.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2">
                        <Laptop className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                        <span className="truncate text-sm font-medium">{device.name}</span>
                        {device.revokedAt ? (
                          <Badge variant="secondary" className="text-[11px]">已撤销</Badge>
                        ) : (
                          <Badge variant="outline" className="text-[11px]">活跃</Badge>
                        )}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        配对于 {formatter.format(device.pairedAt)}
                      </div>
                    </div>
                    {!device.revokedAt && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-8 gap-1 text-xs text-destructive hover:text-destructive shrink-0"
                        onClick={() => void handleRevoke(device)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        撤销
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <Separator />

          <Collapsible open={rewrapOpen} onOpenChange={setRewrapOpen}>
            <CollapsibleTrigger asChild>
              <Button type="button" variant="ghost" size="sm" className="w-full justify-between px-2">
                <span className="flex items-center gap-2 text-sm">
                  <KeyRound className="h-4 w-4 text-muted-foreground" />
                  同步密钥恢复
                </span>
                <ChevronDown className={`h-4 w-4 transition-transform ${rewrapOpen ? 'rotate-180' : ''}`} />
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent className="pt-3">
              <form onSubmit={handleRewrap} className="space-y-3 rounded-lg border bg-muted/20 p-3">
                <div className="space-y-1.5">
                  <Label htmlFor="pane-previous-password">上次加密同步密钥时使用的密码</Label>
                  <Input
                    id="pane-previous-password"
                    type="password"
                    autoComplete="off"
                    required
                    value={previousPassword}
                    onChange={event => setPreviousPassword(event.target.value)}
                  />
                </div>
                <Button type="submit" size="sm" disabled={rewrapBusy}>
                  {rewrapBusy ? '正在更新…' : '更新同步密钥'}
                </Button>
              </form>
            </CollapsibleContent>
          </Collapsible>
        </div>
      </DialogContent>
    </Dialog>
  );
}
