'use client';

import { Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';

interface ImagePreviewDialogProps {
  open: boolean;
  loading: boolean;
  url: string | null;
  error: string | null;
  onOpenChange: (open: boolean) => void;
}

export function ImagePreviewDialog({
  open,
  loading,
  url,
  error,
  onOpenChange,
}: ImagePreviewDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>剪贴板原图</DialogTitle>
        </DialogHeader>
        <div className="flex min-h-48 items-center justify-center overflow-hidden rounded-md bg-muted/40 p-2">
          {loading && <Skeleton className="h-64 w-full rounded-md" />}
          {!loading && error && <p className="text-sm text-destructive">{error}</p>}
          {!loading && !error && url && (
            // eslint-disable-next-line @next/next/no-img-element -- Blob URL from client-side WebCrypto decryption.
            <img src={url} alt="剪贴板原图" className="max-h-[70vh] max-w-full rounded object-contain" />
          )}
        </div>
        <div className="flex justify-end">
          {url && (
            <Button asChild variant="outline" size="sm" className="gap-1.5">
              <a href={url} download="clipboard.png">
                <Download className="h-4 w-4" />
                下载原图
              </a>
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
