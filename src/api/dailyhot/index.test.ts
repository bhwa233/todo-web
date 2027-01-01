import { afterEach, expect, it, vi } from 'vitest';
import axios from 'axios';
import { getHotLists } from './index';

vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn }));
vi.mock('axios', () => ({ default: { get: vi.fn(), post: vi.fn() } }));

const get = vi.mocked(axios.get);
afterEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

it('uses the weekly movie URL and rating from Douban', async () => {
  const url = 'https://movie.douban.com/subject/123/';
  get.mockResolvedValueOnce({
    data: { code: 200, data: [{ title: '电影', url, rating: 8.2 }] },
  });
  expect((await getHotLists('douban-movie')).data).toEqual([
    { title: '电影', url, hot: 8.2 },
  ]);
  expect(get.mock.calls[0][0]).toMatch(/\/v2\/douban\/weekly\/movie$/);
});

it('prefers 60s for Bilibili and recovers from an upstream JSON error', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  get
    .mockResolvedValueOnce({ data: { code: 500, data: null } })
    .mockResolvedValueOnce({
      data: { data: { trending: { list: [{ keyword: 'A&B' }] } } },
    });
  const result = await getHotLists('bilibili');
  expect(get.mock.calls[0][0]).toMatch(/\/v2\/bili$/);
  expect(result.data[0].url).toBe(
    'https://search.bilibili.com/all?keyword=A%26B',
  );
});

it('rejects empty or invalid results instead of caching blank cards', async () => {
  get
    .mockResolvedValueOnce({ data: { code: 200, data: [] } })
    .mockResolvedValueOnce({
      data: { code: 200, data: [{ title: 'bad', link: 'javascript:void(0)' }] },
    });
  await expect(getHotLists('sspai')).rejects.toThrow();
  await expect(getHotLists('zhihu')).rejects.toThrow();
});

it('uses the daily news timestamp from the source', async () => {
  get.mockResolvedValueOnce({
    data: {
      code: 200,
      data: {
        news: ['新闻'],
        link: 'https://example.com',
        updated_at: 1798500713282,
      },
    },
  });
  expect((await getHotLists('daily-news')).updateTime).toBe(1798500713282);
});

it('reads only the pedestrian street chart from the Hupu homepage', async () => {
  get.mockResolvedValueOnce({
    data: `
    <a id="newpcbasketball-1" href="https://bbs.hupu.com/2.html"><div class="hot-title">篮球</div></a>
    <a id="newpcbbs-1" href="https://bbs.hupu.com/1.html"><div class="hot-index">1</div><div class="hot-title">A &amp; B</div></a>
  `,
  });
  expect((await getHotLists('hupu')).data).toEqual([
    { title: 'A & B', url: 'https://bbs.hupu.com/1.html' },
  ]);
});

it('keeps valid WeRead links and ignores incomplete entries', async () => {
  const readerLink = 'https://weread.qq.com/web/reader/abc';
  get.mockResolvedValueOnce({
    data: {
      books: [
        {},
        { bookInfo: { title: '长征', readerLink }, readingCount: 123 },
      ],
    },
  });
  expect((await getHotLists('weread')).data).toEqual([
    { title: '长征', url: readerLink, hot: 123 },
  ]);
});

it('preserves long Juejin IDs without rounding', async () => {
  const content_id = '7723798138158809097';
  get.mockResolvedValueOnce({
    data: { data: [{ content: { content_id, title: '测试' } }] },
  });
  expect((await getHotLists('juejin')).data[0].url).toBe(
    'https://juejin.cn/post/7723798138158809097',
  );
});

it('reads NGA replies and does not cache a failed response as a list', async () => {
  const post = vi.mocked(axios.post);
  post
    .mockResolvedValueOnce({ data: { error: 'unavailable' } })
    .mockResolvedValueOnce({
      data: { result: [[{ subject: '标题', tid: 42, replies: 20 }]] },
    });
  await expect(getHotLists('ngabbs')).rejects.toThrow();
  expect((await getHotLists('ngabbs')).data).toEqual([
    { title: '标题', url: 'https://bbs.nga.cn/read.php?tid=42', hot: 20 },
  ]);
});

it('labels the previous Beijing day when all live Bili sources fail', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-31T18:00:00Z'));
  get
    .mockRejectedValueOnce(new Error())
    .mockRejectedValueOnce(new Error())
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce({
      data: '2026-12-30,old,1,10,10:00,11:00,1,6\n2026-12-31,"A,B",1,15,10:00,11:00,1,6',
    });
  const feed = await getHotLists('bilibili');
  expect(feed.archiveDate).toBe('2026-12-31');
  expect(feed.updateTime).toBeUndefined();
  expect(feed.data.map((item) => item.title)).toEqual(['A,B']);
});
