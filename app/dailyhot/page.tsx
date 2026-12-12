import { Suspense } from 'react';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import DailyHotCard from './DailyHotCard';
import MaoyanMovieCard from './MaoyanMovieCard';
import BoxOfficeMojoWeekendCard from './BoxOfficeMojoWeekendCard';
import HackerNewsCard from './HackerNewsCard';
import { news } from './dailyhotConfig';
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
  if (type === 'weibo') {
    try {
      const response = await axios.get('https://60s.viki.moe/v2/weibo');
      const weiboData: IWeiboResponse = response.data;
      return adaptWeiboData(weiboData);
    } catch (error) {
      console.error('获取微博热搜数据失败:', error);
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
  if (item.name === 'boxoffice-weekend') return <BoxOfficeMojoWeekendCard {...item} />;
  if (item.name === 'hackernews') return <HackerNewsCard {...item} />;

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
