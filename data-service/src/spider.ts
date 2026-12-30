import { Platform, ProducerType, UploadStatus } from '@prisma/client';
import { z } from 'zod';
import { DataServiceError } from '../../src/data/protocol';
import { atomic, guard, insert, update } from './atomic';
import { dateValue, nextVersion, type Database } from './db';
import { spiderRunCommand } from './spider-monitor';

export const spiderReads = new Set([
  'producers',
  'producer',
  'uploadedMedia',
  'pendingCount',
  'remainingUploadCount',
  'uploadMedia',
]);
const idSchema = z.object({ id: z.string().min(1).max(200) });
const dimensions = z
  .number()
  .int()
  .positive()
  .max(2147483647)
  .nullable()
  .optional();
const mediaSchema = z
  .object({
    postId: z.string().min(1),
    producerId: z.string().min(1),
    userId: z.string().nullable(),
    originMediaUrl: z.string().min(1),
    galleryMediaUrl: z.url().refine((value) => /^https?:\/\//i.test(value)),
    thumbnailUrl: z.string().nullable().optional(),
    originSrc: z.string().nullable().optional(),
    width: dimensions,
    height: dimensions,
    createTime: z.date().nullable().optional(),
  })
  .strict();

// Keep claim selection inside each atomic write. A failed post must predate
// this run, and transient video failures get a full day to cool down.
export const nextWeiboPost = `SELECT id FROM Post INDEXED BY weibo_claim_queue
  WHERE platform='WEIBO' AND deletedAt IS NULL AND status IN ('PENDING','FAILED')
    AND (status='PENDING' OR spiderVideoFailure IS NOT 'too_large')
    AND (status='PENDING' OR (updateTime<? AND
      (spiderVideoFailure IS NOT 'temporary' OR updateTime<?)))
  ORDER BY updateTime,id LIMIT 1`;
const videoCutoff = (start: Date) =>
  dateValue(new Date(start.getTime() - 86400000));

export async function spiderCommand(
  db: D1Database,
  prisma: Database,
  operation: string,
  input: unknown,
) {
  if (operation === 'runStart' || operation === 'runUpdate')
    return spiderRunCommand(db, operation, input);
  if (operation === 'producers') {
    const { type } = z.object({ type: z.enum(ProducerType) }).parse(input);
    return prisma.producer.findMany({
      where: { deletedAt: null, type, producerId: { not: null } },
      orderBy: { createTime: 'desc' },
    });
  }
  if (operation === 'producer')
    return prisma.producer.findUnique({ where: idSchema.parse(input) });
  if (operation === 'producerWatermark') {
    const { id } = idSchema.parse(input);
    return prisma.producer.update({
      where: { id },
      data: { lastPostTime: new Date() },
    });
  }
  if (operation === 'upsertPost') {
    const data = z
      .object({
        platform: z.enum(Platform),
        platformId: z.union([z.string(), z.number()]).transform(String),
        userId: z.string(),
        producerId: z.string(),
        createTime: z.date(),
      })
      .parse(input);
    const now = dateValue(nextVersion());
    await db
      .prepare(
        `INSERT INTO Post (id,platform,platformId,userId,producerId,createTime,updateTime,status) VALUES (?,?,?,?,?,?,?,'PENDING') ON CONFLICT(platform,platformId) DO UPDATE SET userId=excluded.userId, producerId=excluded.producerId, createTime=excluded.createTime, updateTime=excluded.updateTime WHERE Post.status <> 'PROCESSING' AND (Post.userId<>excluded.userId OR Post.producerId<>excluded.producerId OR Post.createTime<>excluded.createTime)`,
      )
      .bind(
        crypto.randomUUID(),
        data.platform,
        data.platformId,
        data.userId,
        data.producerId,
        dateValue(data.createTime),
        now,
      )
      .run();
    return prisma.post.findUniqueOrThrow({
      where: {
        platform_platformId: {
          platform: data.platform,
          platformId: data.platformId,
        },
      },
    });
  }
  if (operation === 'claimPostOnce') {
    const { requestId, runStartedAt } = z
      .object({ requestId: z.string().uuid(), runStartedAt: z.date() })
      .strict()
      .parse(input);
    const started = dateValue(runStartedAt);
    const now = dateValue(nextVersion());
    // D1 batch is atomic. Concurrent deliveries of one request share the same
    // claim (including an empty queue) rather than allocating another post.
    const results = await db.batch<{
      post_id: string | null;
      run_started_at: string;
    }>([
      db
        .prepare(
          `INSERT INTO spider_post_claims (request_id,run_started_at,post_id,created_at)
         SELECT ?,?,(${nextWeiboPost}),?
         ON CONFLICT(request_id) DO NOTHING`,
        )
        .bind(requestId, started, started, videoCutoff(runStartedAt), now),
      db
        .prepare(
          `UPDATE Post SET status='PROCESSING', spiderVideoFailure=NULL, updateTime=?
         WHERE id=(SELECT post_id FROM spider_post_claims WHERE request_id=? AND run_started_at=?)
           AND deletedAt IS NULL AND (status='PENDING' OR (status='FAILED' AND updateTime<?))`,
        )
        .bind(now, requestId, started, started),
      db
        .prepare(
          'SELECT post_id,run_started_at FROM spider_post_claims WHERE request_id=?',
        )
        .bind(requestId),
    ]);
    const claim = results[2].results[0];
    if (!claim || claim.run_started_at !== started)
      throw new DataServiceError('CONFLICT', '领取请求标识与采集轮次不匹配。');
    return claim.post_id
      ? prisma.post.findUniqueOrThrow({ where: { id: claim.post_id } })
      : null;
  }
  if (operation === 'claimPost') {
    const { runStartedAt } = z.object({ runStartedAt: z.date() }).parse(input);
    const claimed = await db
      .prepare(
        `UPDATE Post SET status='PROCESSING', spiderVideoFailure=NULL, updateTime=? WHERE id=(${nextWeiboPost}) RETURNING id`,
      )
      .bind(
        dateValue(nextVersion()),
        dateValue(runStartedAt),
        videoCutoff(runStartedAt),
      )
      .first<{ id: string }>();
    return claimed
      ? prisma.post.findUniqueOrThrow({ where: { id: claimed.id } })
      : null;
  }
  if (operation === 'postStatus') {
    const { id, status } = idSchema
      .extend({ status: z.enum(UploadStatus) })
      .parse(input);
    return prisma.post.update({ where: { id }, data: { status } });
  }
  if (operation === 'finishPostClaim') {
    const { id, status, claimedAt, finishedAt, videoFailure } = idSchema
      .extend({
        status: z.enum([UploadStatus.FAILED, UploadStatus.UPLOADED]),
        videoFailure: z.enum(['too_large', 'temporary']).optional(),
        claimedAt: z.date(),
        finishedAt: z.date(),
      })
      .strict()
      .parse(input);
    if (videoFailure && status !== 'FAILED')
      throw new DataServiceError('CONFLICT', '仅失败任务可以记录视频错误。');
    if (finishedAt <= claimedAt)
      throw new DataServiceError('CONFLICT', '完成时间必须晚于领取版本。');
    const updated = await db
      .prepare(
        `UPDATE Post SET status=?, spiderVideoFailure=?, updateTime=? WHERE id=? AND platform='WEIBO'
         AND deletedAt IS NULL AND status='PROCESSING' AND updateTime=? RETURNING id`,
      )
      .bind(
        status,
        videoFailure ?? null,
        dateValue(finishedAt),
        id,
        dateValue(claimedAt),
      )
      .first<{ id: string }>();
    if (updated) return { applied: true };
    const replay = await db
      .prepare(
        `SELECT id FROM Post WHERE id=? AND platform='WEIBO' AND deletedAt IS NULL
         AND status=? AND updateTime=? AND spiderVideoFailure IS ?`,
      )
      .bind(id, status, dateValue(finishedAt), videoFailure ?? null)
      .first<{ id: string }>();
    if (replay) return { applied: true };
    throw new DataServiceError('CONFLICT', '帖子领取版本已变更。');
  }
  if (operation === 'recoverPosts') {
    const { staleBefore } = z.object({ staleBefore: z.date() }).parse(input);
    // Seven days far exceeds the client's bounded retry window. Keep this
    // separate from post recovery: deleting a receipt never changes a post.
    await db
      .prepare('DELETE FROM spider_post_claims WHERE created_at<?')
      .bind(dateValue(new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)))
      .run();
    const result = await prisma.post.updateMany({
      where: {
        platform: Platform.WEIBO,
        deletedAt: null,
        status: UploadStatus.PROCESSING,
        updateTime: { lt: staleBefore },
      },
      data: { status: UploadStatus.PENDING },
    });
    return result.count;
  }
  if (operation === 'pendingCount')
    return prisma.post.count({ where: { status: UploadStatus.PENDING } });
  if (operation === 'uploadedMedia') {
    const { postId } = z.object({ postId: z.string().min(1) }).parse(input);
    // D1 otherwise prefers the status index, scanning nearly every upload.
    const { results } = await db
      .prepare(
        `SELECT originMediaUrl, galleryMediaUrl FROM Media INDEXED BY Media_postId_idx
         WHERE postId=? AND deletedAt IS NULL AND status='UPLOADED'
           AND galleryMediaUrl IS NOT NULL`,
      )
      .bind(postId)
      .all<{ originMediaUrl: string | null; galleryMediaUrl: string }>();
    return results;
  }
  if (operation === 'saveMedia') {
    const rows = z.array(mediaSchema).max(100).parse(input);
    for (const media of rows) {
      await atomic(db, async () => {
        const existing = await prisma.media.findFirst({
          where: {
            postId: media.postId,
            originMediaUrl: media.originMediaUrl,
            deletedAt: null,
          },
        });
        const record = {
          ...media,
          status: UploadStatus.UPLOADED,
          updateTime: nextVersion(existing?.updateTime),
        };
        const statements = existing
          ? !existing.galleryMediaUrl ||
            existing.status !== UploadStatus.UPLOADED
            ? [
                guard(
                  db,
                  'EXISTS (SELECT 1 FROM Media WHERE id=? AND updateTime=?)',
                  existing.id,
                  dateValue(existing.updateTime),
                ),
                update(db, 'Media', existing.id, record),
              ]
            : []
          : [
              guard(
                db,
                'NOT EXISTS (SELECT 1 FROM Media WHERE postId=? AND originMediaUrl=? AND deletedAt IS NULL)',
                media.postId,
                media.originMediaUrl,
              ),
              insert(db, 'Media', record),
            ];
        return { statements, result: async () => null };
      });
    }
    return rows.length;
  }
  if (operation === 'mediaGalleryUrl') {
    const data = z
      .object({
        id: z.number().int(),
        galleryMediaUrl: z.url(),
        status: z.enum(UploadStatus),
      })
      .parse(input);
    await prisma.media.update({
      where: { id: data.id },
      data: { galleryMediaUrl: data.galleryMediaUrl, status: data.status },
    });
    return true;
  }
  if (operation === 'remainingUploadCount')
    return prisma.media.count({
      where: { galleryMediaUrl: null, originMediaUrl: { not: null } },
    });
  if (operation === 'uploadMedia') {
    const { limit } = z
      .object({ limit: z.number().int().min(1).max(1000).default(100) })
      .parse(input);
    return prisma.media.findMany({
      where: { galleryMediaUrl: null, status: UploadStatus.PENDING },
      take: limit,
      orderBy: { createTime: 'desc' },
    });
  }
  throw new DataServiceError('NOT_FOUND', '未知爬虫操作。');
}
