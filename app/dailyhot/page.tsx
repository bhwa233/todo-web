import { Suspense } from 'react';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import DailyHotCard from './DailyHotCard';
import MaoyanMovieCard from './MaoyanMovieCard';
import BoxOfficeMojoWeekendCard from './BoxOfficeMojoWeekendCard';
import HackerNewsCard from './HackerNewsCard';
import { api60s, news } from './dailyhotConfig';
import { FeedTabs, Rates } from './InteractiveCards';
import { Coins, CalendarDays, ArrowRightLeft } from 'lucide-react';
import {
  IData,
  IRootObject,
  getHotLists as getOriginalHotLists,
  getZhihuTopics,
  getDailyNews,
  getAiNews,
} from '@/api/dailyhot';
import axios from 'axios';

export interface HotType {
  label: string;
  name: string;
  show?: boolean;
  subtitle?: string;
  updateTime?: string;
  children: IData[];
  // 为猫眼电影卡添加额外信息
  totalBoxOffice?: string;
  showCount?: string;
  viewCount?: string;
}

export interface IWeiboResponse {
  code: number;
  message: string;
  data: Array<{
    title: string;
    hot_value: number;
    link: string;
  }>;
}

// 数据适配器：将新API返回的微博数据转换为当前应用期望的格式
const adaptWeiboData = (weiboData: IWeiboResponse): IRootObject => {
  const adaptedData: IData[] = weiboData.data.map((item) => ({
    title: item.title,
    desc: '', // 微博API未提供描述信息，使用空字符串
    hot: item.hot_value,
    url: item.link,
  }));

  return {
    code: weiboData.code,
    message: weiboData.message,
    name: 'weibo',
    title: '微博热搜',
    subtitle: '实时微博热搜榜',
    from: 'weibo',
    total: adaptedData.length,
    updateTime: Date.now().toString(),
    data: adaptedData,
  };
};

export const dynamic = 'force-dynamic';
// 猫眼接口可能屏蔽海外 IP，优先部署到香港区域
export const preferredRegion = 'hkg1';

// 根据类型获取数据的函数
const getHotListByType = async (type: string) => {
  // 特殊处理微博热搜，使用新的API端点和适配器
  if (type === 'weibo' || type === 'douyin') {
    try {
      const response = await axios.get(`${api60s}/${type}`);
      const weiboData: IWeiboResponse = response.data;
      return adaptWeiboData(weiboData);
    } catch (error) {
      console.error(`获取 ${type} 热搜数据失败:`, error);
      return {
        code: -1,
        message: '获取数据失败',
        name: 'weibo',
        title: '微博热搜',
        subtitle: '实时微博热搜榜',
        from: 'weibo',
        total: 0,
        updateTime: Date.now().toString(),
        data: [],
      };
    }
  }
  // 处理知乎话题
  else if (type === 'zhihu') {
    return getZhihuTopics();
  }
  // 处理每日新闻
  else if (type === 'daily-news') {
    return getDailyNews();
  }
  // 处理AI资讯
  else if (type === 'ai-news') {
    return getAiNews();
  }
  // 其他类型的热搜继续使用原来的API
  else {
    return getOriginalHotLists(type);
  }
};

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
      .get(`${api60s}/${item.name}`)
      .catch((error) => console.error(item.name, error));
    const data = result?.data.data;
    return (
      <Card className="w-full max-w-2xl bg-zinc-900 text-white">
        <div className="flex items-center gap-2 p-2 border-b border-zinc-800 font-bold">
          <Icon size={24} />
          {item.label}
        </div>
        {!data ? (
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

  const res = await getHotListByType(item.name).catch((error) => {
    console.error(`获取 ${item.label}(${item.name}) 数据失败:`, error);
    return undefined;
  });

  return (
    <DailyHotCard
      data={{
        ...item,
        subtitle: res?.subtitle ?? '',
        updateTime: res?.updateTime ?? Date.now().toString(),
        children: res?.data ?? [],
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
