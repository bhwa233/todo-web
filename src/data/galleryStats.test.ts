import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { countsSql, summarize } from '../../data-service/src/galleryStats';

let db: DatabaseSync;
const migrate = (name: string) =>
  db.exec(readFileSync(`data-service/migrations/${name}.sql`, 'utf8'));

beforeEach(() => {
  db = new DatabaseSync(':memory:');
  migrate('0001_initial');
  migrate('0004_media_random');
  db.exec(`
    INSERT INTO producer(id) VALUES ('a'), ('b');
    INSERT INTO ProducerTag(id, name) VALUES ('x','X'), ('y','Y');
    INSERT INTO "_ProducerToProducerTag" VALUES ('a','x'), ('a','y');
    INSERT INTO Media(producerId, status, galleryMediaUrl) VALUES
      ('a','UPLOADED','a.JPG'), ('a','UPLOADED','b.mov'),
      ('a','PENDING','c.webp'), ('b','UPLOADED','d.mp4'),
      (NULL,'UPLOADED','e.avif'), ('b','UPLOADED','f.png?size=1');
    INSERT INTO Post(id, producerId, userId, platform, platformId, status) VALUES
      ('1','a','u','WEIBO','1','UPLOADED'), ('2','b','u','WEIBO','2','PENDING');
  `);
  migrate('0007_gallery_counts');
});
afterEach(() => db.close());

function read(
  type: 'image' | 'video' | 'livephoto' = 'image',
  producer: string | null = null,
  tags: string[] = [],
) {
  const rows = db.prepare(countsSql(tags)).all(...tags);
  return summarize(rows as Parameters<typeof summarize>[0], {
    type,
    producer,
    tags,
  });
}

it('backfills source counts and preserves overlapping types and tag semantics', () => {
  expect(read().total).toBe(2);
  expect(read().counts.get(':a')).toEqual({ mediaCount: 3, postCount: 1 });
  expect(read('video').total).toBe(2);
  expect(read('livephoto').total).toBe(1);
  expect(read('video', null, ['x', 'y'])).toMatchObject({
    total: 1,
    stats: { uploaded: 1, pending: 1 },
  });
  expect(read('video', 'b', ['x']).total).toBe(0);
  db.exec("DELETE FROM _ProducerToProducerTag WHERE B = 'x'");
  expect(read('image', null, ['x']).total).toBe(0);
});

it('tracks status, suffix, ownership, soft deletion, restore and physical deletion', () => {
  db.exec(`
    UPDATE Media SET status='UPLOADED' WHERE id=3;
    UPDATE Media SET galleryMediaUrl='new.MOV', producerId='b' WHERE id=1;
    UPDATE Media SET deletedAt=1 WHERE id=2;
    UPDATE Post SET status='UPLOADED', producerId='a' WHERE id='2';
    UPDATE Post SET deletedAt=1 WHERE id='1';
  `);
  expect(read('image', 'a')).toMatchObject({
    total: 1,
    stats: { uploaded: 1, pending: 0 },
  });
  expect(read('video', 'b').total).toBe(2);
  expect(read().counts.get(':a')).toEqual({ mediaCount: 1, postCount: 1 });
  db.exec(`
    UPDATE Media SET deletedAt=NULL WHERE id=2;
    DELETE FROM Media WHERE id=3;
    INSERT INTO Media(status, galleryMediaUrl, producerId) VALUES ('UPLOADED','x.gif','b');
    UPDATE Post SET deletedAt=NULL WHERE id='1';
    DELETE FROM Post;
    INSERT INTO Post(id,producerId,userId,platform,platformId) VALUES ('3','a','u','WEIBO','3');
    DELETE FROM producer WHERE id='b';
  `);
  expect(read().total).toBe(2);
  expect(read('livephoto').total).toBe(2);
  expect(read().stats).toEqual({ uploaded: 0, pending: 1 });
  expect(read().counts.has(':b')).toBe(false);
  expect(read().counts.get(':a')).toEqual({ mediaCount: 1, postCount: 1 });
});

it('keeps repeated reads bounded by buckets when media volume grows', () => {
  db.exec(`
    WITH RECURSIVE t(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM t WHERE x<10000)
    INSERT INTO Media(producerId,status,galleryMediaUrl)
    SELECT 'a','UPLOADED','test.jpeg' FROM t;
  `);
  expect(read().total).toBe(10002);
  expect(db.prepare(countsSql([])).all().length).toBe(8);
  expect(db.prepare('EXPLAIN QUERY PLAN ' + countsSql([])).all()).toEqual([
    expect.objectContaining({
      detail: expect.stringContaining('_GalleryCounts'),
    }),
  ]);
});
