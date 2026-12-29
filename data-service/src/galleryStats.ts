import { z } from 'zod';
import type { Database } from './db';

const filters = z
  .object({
    producer: z.string().nullable(),
    type: z.enum(['image', 'video', 'livephoto']),
    tags: z.array(z.string()).max(50).nullable(),
  })
  .strict();

export const countsSql = (tags: string[]) => `
  SELECT source, bucket, n,
    ${
      tags.length
        ? `EXISTS (SELECT 1 FROM "_ProducerToProducerTag"
      WHERE A = substr(source, 2) AND source <> '' AND B IN (${tags.map(() => '?').join(',')}))`
        : '1'
    } AS matchesTag
  FROM _GalleryCounts WHERE n > 0`;

type Count = { source: string; bucket: string; n: number; matchesTag: number };

export function summarize(
  rows: Count[],
  { producer, type }: z.infer<typeof filters>,
) {
  const counts = new Map<string, { mediaCount: number; postCount: number }>();
  const stats = { uploaded: 0, pending: 0 };
  let total = 0;
  for (const { source, bucket, n, matchesTag } of rows) {
    const selected = !producer || source === ':' + producer;
    const entry = counts.get(source) ?? { mediaCount: 0, postCount: 0 };
    if (
      bucket === 'uploaded' ||
      bucket === 'pending' ||
      bucket === 'otherPost'
    ) {
      entry.postCount += n;
      // Post status badges only follow the producer, not the media filters.
      if (selected && bucket !== 'otherPost') stats[bucket] += n;
    } else {
      entry.mediaCount += n;
      const matchesType =
        type === 'video'
          ? bucket === 'mp4' || bucket === 'mov'
          : type === 'livephoto'
            ? bucket === 'mov'
            : bucket === 'image';
      if (selected && matchesTag && matchesType) total += n;
    }
    counts.set(source, entry);
  }
  return { counts, stats, total };
}

export async function galleryStats(
  db: D1Database,
  prisma: Database,
  input: unknown,
) {
  const params = filters.parse(input);
  const tags = params.tags ?? [];
  const statement = db.prepare(countsSql(tags));
  const [rows, sources] = await Promise.all([
    (tags.length ? statement.bind(...tags) : statement).all<Count>(),
    prisma.producer.findMany({
      where: { deletedAt: null },
      orderBy: { createTime: 'asc' },
      include: {
        ProducerToProducerTag: {
          where: { ProducerTag: { deletedAt: null } },
          include: { ProducerTag: true },
        },
      },
    }),
  ]);
  const { counts, stats, total } = summarize(rows.results, params);
  const producers = sources.map(({ ProducerToProducerTag, ...source }) => ({
    ...source,
    tags: ProducerToProducerTag.map((link) => link.ProducerTag),
    ...(counts.get(':' + source.id) ?? { mediaCount: 0, postCount: 0 }),
  }));
  return { producers, stats, total };
}
