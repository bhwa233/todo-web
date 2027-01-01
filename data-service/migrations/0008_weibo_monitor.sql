-- These counters follow the original monitor predicates, including media
-- without a recognised suffix. Gallery counts have different semantics.
CREATE TABLE _WeiboPosts (status TEXT PRIMARY KEY NOT NULL, n INTEGER NOT NULL CHECK(n>=0));
CREATE TABLE _WeiboMedia (id INTEGER PRIMARY KEY, n INTEGER NOT NULL CHECK(n>=0));
INSERT INTO _WeiboPosts SELECT status, count(*) FROM Post
  WHERE deletedAt IS NULL AND platform='WEIBO' GROUP BY status;
INSERT INTO _WeiboMedia SELECT 1,count(*) FROM Media m JOIN Post p ON p.id=m.postId
  WHERE p.deletedAt IS NULL AND p.platform='WEIBO' AND m.deletedAt IS NULL
    AND m.status='UPLOADED' AND m.galleryMediaUrl IS NOT NULL;

CREATE TRIGGER weibo_post_insert AFTER INSERT ON Post
WHEN NEW.platform='WEIBO' AND NEW.deletedAt IS NULL BEGIN
  INSERT INTO _WeiboPosts VALUES(NEW.status,1) ON CONFLICT(status) DO UPDATE SET n=n+1;
END;
-- Count children before ON DELETE SET NULL. The media update trigger will
-- no longer find their parent after SQLite removes the Post row.
CREATE TRIGGER weibo_post_delete BEFORE DELETE ON Post
WHEN OLD.platform='WEIBO' AND OLD.deletedAt IS NULL BEGIN
  UPDATE _WeiboPosts SET n=n-1 WHERE status=OLD.status;
  UPDATE _WeiboMedia SET n=n-(SELECT count(*) FROM Media INDEXED BY Media_postId_idx
    WHERE postId=OLD.id AND deletedAt IS NULL AND status='UPLOADED' AND galleryMediaUrl IS NOT NULL);
END;
CREATE TRIGGER weibo_post_status AFTER UPDATE OF status,platform,deletedAt ON Post
WHEN OLD.status<>NEW.status OR OLD.platform<>NEW.platform OR OLD.deletedAt IS NOT NEW.deletedAt BEGIN
  UPDATE _WeiboPosts SET n=n-1 WHERE status=OLD.status AND OLD.platform='WEIBO' AND OLD.deletedAt IS NULL;
  INSERT INTO _WeiboPosts SELECT NEW.status,1 WHERE NEW.platform='WEIBO' AND NEW.deletedAt IS NULL
    ON CONFLICT(status) DO UPDATE SET n=n+1;
END;
CREATE TRIGGER weibo_post_visibility AFTER UPDATE OF platform,deletedAt ON Post
WHEN (OLD.platform='WEIBO' AND OLD.deletedAt IS NULL) <> (NEW.platform='WEIBO' AND NEW.deletedAt IS NULL) BEGIN
  UPDATE _WeiboMedia SET n=n+(CASE WHEN NEW.platform='WEIBO' AND NEW.deletedAt IS NULL THEN 1 ELSE -1 END)
    *(SELECT count(*) FROM Media INDEXED BY Media_postId_idx
      WHERE postId=NEW.id AND deletedAt IS NULL AND status='UPLOADED' AND galleryMediaUrl IS NOT NULL);
END;

CREATE TRIGGER weibo_media_insert AFTER INSERT ON Media
WHEN NEW.deletedAt IS NULL AND NEW.status='UPLOADED' AND NEW.galleryMediaUrl IS NOT NULL BEGIN
  UPDATE _WeiboMedia SET n=n+1 WHERE EXISTS(SELECT 1 FROM Post WHERE id=NEW.postId AND platform='WEIBO' AND deletedAt IS NULL);
END;
CREATE TRIGGER weibo_media_delete AFTER DELETE ON Media
WHEN OLD.deletedAt IS NULL AND OLD.status='UPLOADED' AND OLD.galleryMediaUrl IS NOT NULL BEGIN
  UPDATE _WeiboMedia SET n=n-1 WHERE EXISTS(SELECT 1 FROM Post WHERE id=OLD.postId AND platform='WEIBO' AND deletedAt IS NULL);
END;
CREATE TRIGGER weibo_media_update AFTER UPDATE OF postId,deletedAt,status,galleryMediaUrl ON Media
WHEN OLD.postId IS NOT NEW.postId OR OLD.deletedAt IS NOT NEW.deletedAt
  OR OLD.status<>NEW.status OR (OLD.galleryMediaUrl IS NULL)<>(NEW.galleryMediaUrl IS NULL) BEGIN
  UPDATE _WeiboMedia SET n=n
    + (NEW.deletedAt IS NULL AND NEW.status='UPLOADED' AND NEW.galleryMediaUrl IS NOT NULL
        AND EXISTS(SELECT 1 FROM Post WHERE id=NEW.postId AND platform='WEIBO' AND deletedAt IS NULL))
    - (OLD.deletedAt IS NULL AND OLD.status='UPLOADED' AND OLD.galleryMediaUrl IS NOT NULL
        AND EXISTS(SELECT 1 FROM Post WHERE id=OLD.postId AND platform='WEIBO' AND deletedAt IS NULL));
END;

-- Keep failed videos visible as FAILED. Resetting to PENDING reopens a post.
ALTER TABLE Post ADD COLUMN spiderVideoFailure TEXT;
CREATE INDEX weibo_claim_queue ON Post(updateTime,id,status,spiderVideoFailure)
  WHERE platform='WEIBO' AND deletedAt IS NULL AND status IN ('PENDING','FAILED')
    AND (status='PENDING' OR spiderVideoFailure IS NOT 'too_large');
