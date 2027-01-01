'use client';

import Image from 'next/image';
import { useState, useEffect, type ReactNode } from 'react';
import { Card } from '@/components/ui/card';
import { api60s } from '@/api/dailyhot/base';

type Entry = {
  title: string;
  link: string;
  id?: number;
  score?: number;
  author?: string;
};

export function FeedTabs({
  name,
  label,
  children,
}: {
  name: string;
  label: string;
  children?: ReactNode;
}) {
  const hn = name === 'hackernews';
  const tabs = hn ? ['热门', '最新', '精选'] : ['最新资讯', '排行榜'];
  const [active, setActive] = useState(0);
  const [feeds, setFeeds] = useState<Record<string, Entry[]>>({});
  const [error, setError] = useState('');
  // Match the existing 30-story Hacker News front page.
  const path = hn
    ? ['', 'hacker-news/new?limit=30', 'hacker-news/best?limit=30'][active]
    : ['it-news', 'it-news/rank'][active];
  const entries = feeds[path];
  useEffect(() => {
    if (!path || entries) return;
    const controller = new AbortController();
    fetch(`${api60s}/${path}`, { signal: controller.signal })
      .then(
        (response) =>
          response.json() as Promise<{
            code: number;
            data: Entry[];
            message: string;
          }>,
      )
      .then(({ code, data, message }) => {
        if (code !== 200 || !Array.isArray(data) || !data.length)
          throw new Error(message);
        setFeeds((prev) => ({ ...prev, [path]: data }));
      })
      .catch((reason) => {
        if (!controller.signal.aborted) {
          console.error(path, reason);
          setError(path);
        }
      });
    return () => controller.abort();
  }, [path, entries]);

  return (
    <div className="relative max-w-2xl">
      <div className="absolute right-2 top-2 z-10 flex gap-1 text-xs">
        {tabs.map((tab, i) => (
          <button
            key={tab}
            aria-pressed={active === i}
            className="rounded px-1 py-1 text-zinc-400 hover:text-white aria-pressed:bg-zinc-700 aria-pressed:text-white"
            onClick={() => {
              if (i !== active) {
                setActive(i);
                setError('');
              }
            }}
          >
            {tab}
          </button>
        ))}
      </div>
      {!path ? (
        children
      ) : (
        <Card className="w-full max-w-2xl bg-zinc-900 text-white">
          <div className="flex h-[41px] items-center gap-2 border-b border-zinc-800 p-2 font-bold">
            <Image
              src={hn ? '/logo/y18.svg' : '/logo/ithome.png'}
              width={24}
              height={24}
              alt=""
            />
            {label}
          </div>
          <div
            key={path}
            className="h-[410px] overflow-auto divide-y divide-zinc-800"
          >
            {!entries ? (
              <p role="status" className="p-4">
                {error === path ? '数据加载失败' : '加载中…'}
              </p>
            ) : (
              entries.map((entry, i) => (
                <div
                  key={entry.link}
                  className="flex gap-3 p-2 hover:bg-zinc-800/50"
                >
                  <span className="text-zinc-400">{i + 1}</span>
                  <div className="min-w-0 break-words">
                    <a
                      className="hover:text-blue-400 visited:text-blue-600"
                      href={entry.link}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {entry.title}
                    </a>
                    {hn && (
                      <div className="text-sm text-zinc-400">
                        {entry.score} 分 · {entry.author} ·{' '}
                        <a
                          href={`https://news.ycombinator.com/item?id=${entry.id}`}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          讨论
                        </a>
                      </div>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
          <p className="border-t border-zinc-800 p-2 text-right text-sm text-zinc-400">
            {tabs[active]}
          </p>
        </Card>
      )}
    </div>
  );
}

type Rate = { currency: string; rate: number };

export function Rates({ rates, updated }: { rates: Rate[]; updated: string }) {
  const [base, setBase] = useState('CNY');
  const divisor = rates.find((row) => row.currency === base)!.rate;
  const priority = ['GBP', 'EUR', 'JPY', 'HKD', 'USD', 'CNY'];
  const sorted = [...rates].sort(
    (a, b) =>
      priority.lastIndexOf(b.currency) - priority.lastIndexOf(a.currency),
  );
  return (
    <>
      <div className="h-[410px] overflow-auto divide-y divide-zinc-800">
        <label className="sticky top-0 flex justify-between bg-zinc-900 p-2">
          基准货币
          <select
            value={base}
            onChange={(event) => setBase(event.target.value)}
            className="bg-zinc-800 px-2"
          >
            {sorted.map(({ currency }) => (
              <option key={currency}>{currency}</option>
            ))}
          </select>
        </label>
        {sorted
          .filter((row) => row.currency !== base)
          .map(({ currency, rate }) => (
            <div
              key={currency}
              className="flex justify-between p-2 tabular-nums"
            >
              <span>1 {base}</span>
              <span>
                {Number((rate / divisor).toPrecision(7))} {currency}
              </span>
            </div>
          ))}
      </div>
      <p className="border-t border-zinc-800 p-2 text-right text-sm text-zinc-400">
        更新于 {updated}
      </p>
    </>
  );
}
