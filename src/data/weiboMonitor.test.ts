import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { nextWeiboPost } from '../../data-service/src/spider';

let db: DatabaseSync;
beforeEach(() => {
  db = new DatabaseSync(':memory:');
  const dir = 'data-service/migrations';
  for (const name of readdirSync(dir).sort()) {
    if (name.startsWith('0008'))
      db.exec(`
      INSERT INTO producer(id) VALUES ('a');
      INSERT INTO Post(id,producerId,userId,platform,platformId,status,updateTime) VALUES
        ('1','a','u','WEIBO','1','FAILED','2026-01-01'),
        ('2','a','u','OTHER','2','PENDING','2026-01-02');
      INSERT INTO Media(postId,status,galleryMediaUrl) VALUES ('1','UPLOADED','unknown'),('2','UPLOADED','x');
    `);
    db.exec(readFileSync(dir + '/' + name, 'utf8'));
  }
});
afterEach(() => db.close());

it('keeps both monitor totals equal to the original queries through visibility and ownership changes', () => {
  for (const sql of [
    'SELECT 1',
    "UPDATE Post SET status='PROCESSING' WHERE id='1'",
    "UPDATE Media SET postId='1'",
    'UPDATE Media SET galleryMediaUrl=NULL',
    "UPDATE Media SET galleryMediaUrl='x'",
    "UPDATE Media SET deletedAt='today'",
    'UPDATE Media SET deletedAt=NULL',
    "UPDATE Post SET deletedAt='today'",
    "UPDATE Post SET deletedAt=NULL,platform='WEIBO'",
    "DELETE FROM Post WHERE id='1'",
    "INSERT INTO Post(id,producerId,userId,platform,platformId) VALUES ('3','a','u','WEIBO','3')",
    "INSERT INTO Media(postId,status,galleryMediaUrl) VALUES ('3','UPLOADED','x')",
    'DELETE FROM Media',
  ]) {
    db.exec(sql);
    expect(
      db
        .prepare('SELECT status,n FROM _WeiboPosts WHERE n>0 ORDER BY status')
        .all(),
      sql,
    ).toEqual(
      db
        .prepare(
          "SELECT status,count(*) n FROM Post WHERE platform='WEIBO' AND deletedAt IS NULL GROUP BY status ORDER BY status",
        )
        .all(),
    );
    expect(db.prepare('SELECT n FROM _WeiboMedia').get(), sql).toEqual(
      db
        .prepare(
          `SELECT count(*) n FROM Media m JOIN Post p ON p.id=m.postId WHERE p.platform='WEIBO' AND p.deletedAt IS NULL AND m.deletedAt IS NULL AND m.status='UPLOADED' AND m.galleryMediaUrl IS NOT NULL`,
        )
        .get(),
    );
  }
});

it('uses the ordered queue and honors retry deadlines and explicit resets', () => {
  const plan = db.prepare('EXPLAIN QUERY PLAN ' + nextWeiboPost).all('a', 'b');
  expect(JSON.stringify(plan)).toContain('weibo_claim_queue');
  expect(JSON.stringify(plan)).not.toContain('TEMP B-TREE');
  const next = () => db.prepare(nextWeiboPost).get('2026-01-02', '2026-01-01');
  expect(next()).toEqual({ id: '1' });
  db.exec("UPDATE Post SET spiderVideoFailure='temporary'");
  expect(next()).toBeUndefined();
  expect(db.prepare(nextWeiboPost).get('2026-01-03', '2026-01-02')).toEqual({
    id: '1',
  });
  db.exec("UPDATE Post SET spiderVideoFailure='too_large'");
  expect(next()).toBeUndefined();
  db.exec("UPDATE Post SET status='PENDING'");
  expect(next()).toEqual({ id: '1' });
});
