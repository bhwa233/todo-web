import type { IData } from '@/api/dailyhot';
import Image from 'next/image';
import React from 'react';
import { formatTime } from './formatTime';
import { Card } from '../../src/components/ui/card';
import { ScrollArea } from '../../src/components/ui/scroll-area';
import Link from 'next/link';

interface Props {
  data: {
    name: string;
    label: string;
    updateTime?: string | number;
    children: IData[];
    error?: string;
    source?: string;
    archiveDate?: string;
  };
}
const DailyHotCard = ({ data }: Props) => {
  const date = formatTime(data.updateTime);
  return (
    <Card className="w-full max-w-2xl bg-zinc-900 text-white">
      <div className="p-2 border-b border-zinc-800">
        <div className="flex items-center gap-2">
          <Image
            src={`/logo/${data.name}.png`}
            alt="avatar"
            loading="lazy"
            width={24}
            height={24}
            style={{
              height: 24,
            }}
          />
          <span className="font-bold ">{data.label}</span>
          {data.archiveDate && (
            <a
              className="ml-auto text-xs text-zinc-400 hover:underline"
              target="_blank"
              rel="noopener noreferrer"
              href="https://github.com/data-x-api/hot-search-archive"
            >
              {data.archiveDate} 存档 · DataXAPI
            </a>
          )}
        </div>
      </div>
      {data.error ? (
        <p
          role="status"
          className="flex flex-col gap-2 h-[410px] items-center justify-center text-sm text-zinc-400"
        >
          {data.error}
          {data.source && (
            <a
              href={data.source}
              className="text-blue-400 hover:underline"
              target="_blank"
              rel="noopener noreferrer"
            >
              前往{data.label}
            </a>
          )}
        </p>
      ) : (
        <ScrollArea className="h-[410px]">
          <div className="divide-y divide-zinc-800">
            {data.children.map((topic, index) => (
              <div
                key={index}
                className="flex items-center gap-4 p-2 hover:bg-zinc-800/50 transition-colors"
              >
                <div className="w-4 h-4 rounded-full bg-zinc-800 flex items-center justify-center shrink-0">
                  <span className="text-sm font-medium text-zinc-400">
                    {index + 1}
                  </span>
                </div>
                <Link
                  href={topic.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className=" min-w-0 text-base  cursor-pointer text-zinc-50 hover:text-blue-400 flex-1 visited:text-blue-600  w-32"
                  title={topic.title}
                >
                  {topic.title}
                </Link>
                <div className="text-sm text-zinc-400 shrink-0">
                  {topic.hot}
                </div>
              </div>
            ))}
          </div>
        </ScrollArea>
      )}
      {date && (
        <div className="p-2 border-t border-zinc-800">
          <p className="text-sm text-zinc-400 text-right">更新时间:{date}</p>
        </div>
      )}
    </Card>
  );
};
export default DailyHotCard;
