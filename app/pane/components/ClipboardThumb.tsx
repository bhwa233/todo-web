'use client';

import { useEffect, useRef, useState } from 'react';
import { Skeleton } from '@/components/ui/skeleton';

interface ClipboardThumbProps {
  objectId: string;
  loadThumbnail: (objectId: string) => Promise<string>;
  onPreview: (objectId: string) => void;
}

export function ClipboardThumb({ objectId, loadThumbnail, onPreview }: ClipboardThumbProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    const element = containerRef.current;
    if (!element) return;

    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      loadThumbnail(objectId)
        .then(url => {
          if (active) setSrc(url);
        })
        .catch(() => {
          if (active) setFailed(true);
        });
    });

    observer.observe(element);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [objectId, loadThumbnail]);

  return (
    <div ref={containerRef} className="mt-2">
      {src ? (
        <button
          type="button"
          onClick={() => onPreview(objectId)}
          title="点击查看原图"
          className="group block overflow-hidden rounded-md border bg-muted/40 transition-colors hover:border-ring/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- Blob URL from client-side WebCrypto decryption. */}
          <img
            src={src}
            alt="剪贴板缩略图，点击查看原图"
            className="block h-36 w-56 max-w-full cursor-zoom-in object-contain object-left transition-transform group-hover:scale-[1.01]"
          />
        </button>
      ) : failed ? (
        <p className="text-xs text-muted-foreground">缩略图加载失败，请点击「查看原图」重试。</p>
      ) : (
        <Skeleton className="h-36 w-56 max-w-full rounded-md" />
      )}
    </div>
  );
}
