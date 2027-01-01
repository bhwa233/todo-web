import { Suspense } from 'react';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import DailyHotCard from './DailyHotCard';
import MaoyanMovieCard from './MaoyanMovieCard';
import BoxOfficeMojoWeekendCard from './BoxOfficeMojoWeekendCard';
import HackerNewsCard from './HackerNewsCard';
import { news } from './dailyhotConfig';
import { FeedTabs, Rates } from './InteractiveCards';
import { Coins, CalendarDays, ArrowRightLeft } from 'lucide-react';
import { api60s } from '@/api/dailyhot/base';
import { getHotLists } from '@/api/dailyhot';
import axios from 'axios';

export const dynamic = 'force-dynamic';
// 猫眼接口可能屏蔽海外 IP，优先部署到香港区域
export const preferredRegion = 'hkg1';

async function HotList(item: (typeof news)[number]) {
  if (item.name === 'maoyan-movie') return <MaoyanMovieCard {...item} />;
  if (item.name === 'boxoffice-weekend')
    return <BoxOfficeMojoWeekendCard {...item} />;
  if (item.name === 'hackernews')
    return (
      <FeedTabs {...item}>
        <HackerNewsCard {...item} />
      </FeedTabs>
    );
  if (item.name === 'ithome') return <FeedTabs {...item} />;
  if (['exchange-rate', 'gold-price', 'moyu'].includes(item.name)) {
    const Icon =
      item.name === 'exchange-rate'
        ? ArrowRightLeft
        : item.name === 'gold-price'
          ? Coins
          : CalendarDays;
    const result = await axios
      .get(`${api60s}/${item.name}`, { timeout: 6000 })
      .catch((error) => console.error(item.name, error.message));
    const data = result?.data?.code === 200 ? result.data.data : null;
    return (
      <Card className="w-full max-w-2xl bg-zinc-900 text-white">
        <div className="flex items-center gap-2 p-2 border-b border-zinc-800 font-bold">
          <Icon size={24} />
          {item.label}
        </div>
        {!data || (item.name === 'gold-price' && !data.metals?.length) ? (
          <p className="p-4 text-red-400">数据加载失败</p>
        ) : item.name === 'exchange-rate' ? (
          <Rates rates={data.rates} updated={data.updated} />
        ) : item.name === 'gold-price' ? (
          <>
            <div className="h-[410px] overflow-auto divide-y divide-zinc-800">
              {data.metals.map(
                (metal: {
                  name: string;
                  today_price: string;
                  unit: string;
                  updated: string;
                }) => (
                  <div
                    key={metal.name}
                    className="flex justify-between gap-2 p-3"
                  >
                    <div>
                      {metal.name}
                      <div className="text-xs text-zinc-400">
                        {metal.updated}
                      </div>
                    </div>
                    <span className="text-amber-400 tabular-nums">
                      {metal.today_price} {metal.unit}
                    </span>
                  </div>
                ),
              )}
            </div>
            <p className="p-2 text-right text-sm text-zinc-400">{data.date}</p>
          </>
        ) : (
          <>
            <div className="h-[410px] overflow-auto space-y-5 p-4">
              <p className="text-xl font-bold">
                {data.date.weekday} ·{' '}
                {data.today.isWorkday ? '工作日' : '休息日'}
              </p>
              <p className="text-zinc-300">{data.moyuQuote}</p>
              {Object.entries({
                week: '本周',
                month: '本月',
                year: '今年',
              }).map(([key, title]) => (
                <div key={key}>
                  <div className="flex justify-between text-sm">
                    <span>{title}</span>
                    {data.progress[key].percentage}%
                  </div>
                  <progress
                    className="w-full h-2 accent-teal-400"
                    value={data.progress[key].passed}
                    max={data.progress[key].total}
                  />
                </div>
              ))}
              <p>
                距离周末 {data.countdown.toWeekEnd} 天 · 距离年底{' '}
                {data.countdown.toYearEnd} 天
              </p>
            </div>
            <p className="p-2 text-right text-sm text-zinc-400">
              {data.date.gregorian}
            </p>
          </>
        )}
      </Card>
    );
  }

  const result = await getHotLists(item.name).catch((error: unknown) => {
    console.error(item.name, error instanceof Error ? error.message : error);
    return {
      data: [],
      updateTime: undefined,
      error: '数据加载失败，请稍后重试',
    };
  });
  return (
    <DailyHotCard
      data={{
        ...item,
        updateTime: result.updateTime,
        archiveDate: 'archiveDate' in result ? result.archiveDate : undefined,
        children: result.data,
        error: 'error' in result ? result.error : undefined,
      }}
    />
  );
}

function HotListSkeleton({ label }: { label: string }) {
  return (
    <Card aria-busy="true" className="w-full max-w-2xl bg-zinc-900 text-white">
      <div className="p-2 border-b border-zinc-800 font-bold">{label}</div>
      <div className="h-[410px] flex flex-col justify-around px-2">
        {Array.from({ length: 10 }, (_, i) => (
          <Skeleton key={i} className="h-4 w-full bg-zinc-800" />
        ))}
      </div>
      <div className="p-2 border-t border-zinc-800">
        <Skeleton className="ml-auto h-5 w-28 bg-zinc-800" />
      </div>
    </Card>
  );
}

export default function DailyHot() {
  return (
    <div className="m-6">
      <div className="grid md:grid-cols-3 gap-6">
        {news.map((item) => (
          <div className="w-full overflow-auto" key={item.name}>
            <Suspense fallback={<HotListSkeleton label={item.label} />}>
              <HotList {...item} />
            </Suspense>
          </div>
        ))}
      </div>
    </div>
  );
}
