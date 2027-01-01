import axios from 'axios';
import { DomUtils, parseDocument } from 'htmlparser2';
import { z } from 'zod';

const options = { timeout: 8000 };
const id = z.union([z.string().min(1), z.number().int().positive()]);
const title = z.string().trim().min(1);
const count = z.number().nullish();

function rows<T>(input: unknown, schema: z.ZodType<T>) {
  const items = z.array(z.unknown()).parse(input);
  return items
    .flatMap((item) => {
      const parsed = schema.safeParse(item);
      return parsed.success ? [parsed.data] : [];
    })
    .slice(0, 50);
}

async function get(url: string) {
  const response = await axios.get(url, options);
  return response.data;
}

async function hupu() {
  const html = await get('https://www.hupu.com/');
  const doc = parseDocument(html);
  // The home page also contains basketball and football rankings.
  const links = DomUtils.findAll(
    (el) => el.name === 'a' && el.attribs.id?.startsWith('newpcbbs-') === true,
    doc.children,
  );
  return links.map((link) => {
    const text = DomUtils.findOne(
      (el) => el.attribs.class === 'hot-title',
      link.children,
    );
    return {
      title: text ? DomUtils.textContent(text) : '',
      url: link.attribs.href,
    };
  });
}

export async function getDirectTopics(type: string) {
  switch (type) {
    case 'hupu':
      return hupu();
    case 'ngabbs': {
      const { data } = await axios.post(
        'https://ngabbs.com/nuke.php?__lib=load_topic&__act=load_topic_reply_ladder2&opt=1&all=1',
        '__output=14',
        {
          ...options,
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            Referer: 'https://ngabbs.com/',
          },
        },
      );
      return rows(
        data.result?.[0],
        z.object({ tid: id, subject: title, replies: count }),
      ).map((item) => ({
        title: item.subject,
        url: `https://bbs.nga.cn/read.php?tid=${item.tid}`,
        hot: item.replies,
      }));
    }
    case 'sspai': {
      const result = await get(
        `https://sspai.com/api/v1/article/tag/page/get?limit=40&tag=${encodeURIComponent('热门文章')}`,
      );
      return rows(result.data, z.object({ id, title, like_count: count })).map(
        (item) => ({
          title: item.title,
          url: `https://sspai.com/post/${item.id}`,
          hot: item.like_count,
        }),
      );
    }
    case 'v2ex': {
      const result = await get('https://www.v2ex.com/api/topics/hot.json');
      return rows(
        result,
        z.object({ title, url: z.httpUrl(), replies: count }),
      ).map((item) => ({
        title: item.title,
        url: item.url,
        hot: item.replies,
      }));
    }
    case 'zhihu-daily': {
      const result = await get('https://daily.zhihu.com/api/4/news/latest');
      return rows(result.stories, z.object({ title, url: z.httpUrl() }));
    }
    case '36kr': {
      const { data } = await axios.post(
        'https://gateway.36kr.com/api/mis/nav/home/nav/rank/hot',
        {
          partner_id: 'wap',
          param: { siteId: 1, platformId: 2 },
          timestamp: Date.now(),
        },
        options,
      );
      return rows(
        data.data?.hotRankList,
        z.object({
          itemId: id,
          templateMaterial: z.object({
            widgetTitle: title,
            statCollect: count,
          }),
        }),
      ).map((item) => ({
        title: item.templateMaterial.widgetTitle,
        url: `https://36kr.com/p/${item.itemId}`,
        hot: item.templateMaterial.statCollect,
      }));
    }
    case 'juejin': {
      const result = await get(
        'https://api.juejin.cn/content_api/v1/content/article_rank?category_id=1&type=hot',
      );
      return rows(
        result.data,
        z.object({
          content: z.object({ title, content_id: id }),
          content_counter: z.object({ hot_rank: count }).optional(),
        }),
      ).map((item) => ({
        title: item.content.title,
        url: `https://juejin.cn/post/${item.content.content_id}`,
        hot: item.content_counter?.hot_rank,
      }));
    }
    case 'netease-news': {
      const result = await get('https://m.163.com/fe/api/hot/news/flow');
      return rows(result.data?.list, z.object({ title, url: z.httpUrl() }));
    }
    case 'weread': {
      const result = await get(
        'https://weread.qq.com/web/bookListInCategory/rising?rank=1',
      );
      return rows(
        result.books,
        z.object({
          bookInfo: z.object({ title, readerLink: z.httpUrl() }),
          readingCount: count,
        }),
      ).map((item) => ({
        title: item.bookInfo.title,
        url: item.bookInfo.readerLink,
        hot: item.readingCount,
      }));
    }
    case 'hellogithub': {
      const result = await get(
        'https://abroad.hellogithub.com/v1/?sort_by=featured&tid=&page=1',
      );
      return rows(
        result.data,
        z.object({ title, item_id: id, clicks_total: count }),
      ).map((item) => ({
        title: item.title,
        url: `https://hellogithub.com/repository/${item.item_id}`,
        hot: item.clicks_total,
      }));
    }
    default:
      throw new Error(`未知榜单: ${type}`);
  }
}
