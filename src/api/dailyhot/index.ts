import axios from 'axios';
import { unstable_cache } from 'next/cache';
import { z } from 'zod';

import { getDirectTopics } from './direct';
import { api60s } from './base';

export async function fetch60s<T>(path: string): Promise<T> {
  const { data } = await axios.get(`${api60s}/${path}`, { timeout: 6000 });
  if (data?.code !== 200 || data.data == null) {
    throw new Error(`60s ${path}: ${data?.code ?? 'invalid response'}`);
  }
  return data.data;
}

const topic = z.object({
  title: z.string().trim().min(1),
  url: z.httpUrl(),
  hot: z.union([z.number(), z.string()]).nullish(),
});
export type IData = z.infer<typeof topic>;
interface Feed {
  data: IData[];
  updateTime?: string | number;
  archiveDate?: string;
}

function feed(items: unknown[], updateTime?: string | number): Feed {
  const data = items.flatMap((item) => {
    const result = topic.safeParse(item);
    return result.success ? [result.data] : [];
  });
  if (!data.length) throw new Error('榜单为空或格式异常');
  return { data, updateTime: updateTime ?? Date.now() };
}

async function getBili() {
  try {
    const items = await fetch60s<{ title: string; link: string }[]>('bili');
    return feed(items.map((item) => ({ title: item.title, url: item.link })));
  } catch (error) {
    console.warn(
      '60s B站热搜不可用，改用官方接口',
      error instanceof Error && error.message,
    );
  }

  for (const endpoint of [
    'https://api.bilibili.com/x/web-interface/wbi/search/square?limit=50',
    'https://app.bilibili.com/x/v2/search/trending/ranking?limit=50',
  ]) {
    try {
      const { data } = await axios.get(endpoint, { timeout: 3500 });
      const items: { keyword: string; is_commercial?: string }[] =
        data.data.trending?.list ?? data.data.list;
      return feed(
        items
          .filter((item) => Number(item.is_commercial ?? 0) === 0)
          .map((item) => biliTopic(item.keyword)),
      );
    } catch (error) {
      console.warn(
        'B站实时接口不可用',
        error instanceof Error && error.message,
      );
    }
  }

  // Use only yesterday's dated snapshot, never present it as a live update.
  const archiveDate = new Date(Date.now() - 16 * 3600000)
    .toISOString()
    .slice(0, 10);
  const { data: csv } = await axios.get<string>(
    `https://raw.githubusercontent.com/data-x-api/hot-search-archive/main/data/bilibili/${archiveDate.slice(0, 7)}.csv`,
    { timeout: 5000, responseType: 'text' },
  );
  const items = csv
    .split(/\r?\n/)
    .filter((line) => line.startsWith(archiveDate + ','))
    .slice(0, 50)
    .map((line) => {
      // Only the topic column may contain commas or escaped quotes.
      const keyword = line
        .split(',')
        .slice(1, -6)
        .join(',')
        .replace(/^"(.*)"$/, '$1')
        .replaceAll('""', '"');
      return biliTopic(keyword);
    });
  return { data: feed(items).data, archiveDate };
}

function biliTopic(title: string) {
  return {
    title,
    url: `https://search.bilibili.com/all?keyword=${encodeURIComponent(title)}`,
  };
}

async function loadFeed(type: string): Promise<Feed> {
  switch (type) {
    case 'bilibili':
      return getBili();
    case 'douban-movie': {
      const items = await fetch60s<
        { title: string; url: string; rating: number }[]
      >('douban/weekly/movie');
      return feed(
        items.map(({ title, url, rating }) => ({ title, url, hot: rating })),
      );
    }
    case 'weibo':
    case 'zhihu': {
      const items = await fetch60s<
        {
          title: string;
          link: string;
          hot_value?: number;
          answer_cnt?: number;
        }[]
      >(type);
      return feed(
        items.map((item) => ({
          title: item.title,
          url: item.link,
          hot: type === 'zhihu' ? item.answer_cnt : item.hot_value,
        })),
      );
    }
    case 'daily-news': {
      const daily = await fetch60s<{
        news: string[];
        link: string;
        updated_at: number;
      }>('60s');
      return feed(
        daily.news.map((title) => ({ title, url: daily.link })),
        daily.updated_at,
      );
    }
    case 'ai-news': {
      const daily = await fetch60s<{ news: { title: string; link: string }[] }>(
        'ai-news',
      );
      return feed(
        daily.news.map((item) => ({ title: item.title, url: item.link })),
      );
    }
    default:
      return feed(await getDirectTopics(type));
  }
}

// Only cache successful responses. Failures propagate to the individual card.
const cachedFeed = unstable_cache(loadFeed, ['dailyhot-v3'], {
  revalidate: 1800,
});
const dailyFeed = unstable_cache(loadFeed, ['dailyhot-news-v2'], {
  revalidate: 3600,
});
export function getHotLists(type: string) {
  if (type === 'weibo') return loadFeed(type);
  return type === 'daily-news' || type === 'ai-news'
    ? dailyFeed(type)
    : cachedFeed(type);
}
