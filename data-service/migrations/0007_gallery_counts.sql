-- NULL producers are valid for Media. Prefix real IDs to keep even '' distinct.
-- Keep the same case-insensitive suffix rules as the gallery list queries.
ALTER TABLE Media ADD COLUMN _galleryBucket TEXT GENERATED ALWAYS AS (
  CASE
    WHEN deletedAt IS NOT NULL THEN NULL
    WHEN status <> 'UPLOADED' THEN 'otherMedia'
    WHEN lower(substr(galleryMediaUrl,-4)) IN ('.jpg','.png','.gif')
      OR lower(substr(galleryMediaUrl,-5)) IN ('.jpeg','.webp','.avif') THEN 'image'
    WHEN lower(substr(galleryMediaUrl,-4)) = '.mp4' THEN 'mp4'
    WHEN lower(substr(galleryMediaUrl,-4)) = '.mov' THEN 'mov'
    ELSE 'otherMedia'
  END
) VIRTUAL;

ALTER TABLE Post ADD COLUMN _galleryBucket TEXT GENERATED ALWAYS AS (
  CASE
    WHEN deletedAt IS NOT NULL THEN NULL
    WHEN status = 'UPLOADED' THEN 'uploaded'
    WHEN status = 'PENDING' THEN 'pending'
    ELSE 'otherPost'
  END
) VIRTUAL;

CREATE TABLE _GalleryCounts (
  source TEXT NOT NULL,
  bucket TEXT NOT NULL,
  n INTEGER NOT NULL CHECK (n >= 0),
  PRIMARY KEY (source, bucket)
) WITHOUT ROWID;

INSERT INTO _GalleryCounts
SELECT coalesce(':' || producerId, ''), _galleryBucket, count(*)
FROM Media WHERE _galleryBucket IS NOT NULL GROUP BY 1, 2;

CREATE TRIGGER _GalleryCounts_Media_insert AFTER INSERT ON Media
WHEN NEW._galleryBucket IS NOT NULL BEGIN
  INSERT INTO _GalleryCounts VALUES (coalesce(':' || NEW.producerId, ''), NEW._galleryBucket, 1)
  ON CONFLICT(source, bucket) DO UPDATE SET n = n + 1;
END;

CREATE TRIGGER _GalleryCounts_Media_delete AFTER DELETE ON Media
WHEN OLD._galleryBucket IS NOT NULL BEGIN
  UPDATE _GalleryCounts SET n = n - 1
  WHERE source = coalesce(':' || OLD.producerId, '') AND bucket = OLD._galleryBucket;
END;

CREATE TRIGGER _GalleryCounts_Media_update AFTER UPDATE OF producerId, deletedAt, status, galleryMediaUrl ON Media
WHEN OLD.producerId IS NOT NEW.producerId OR OLD._galleryBucket IS NOT NEW._galleryBucket BEGIN
  UPDATE _GalleryCounts SET n = n - 1
  WHERE source = coalesce(':' || OLD.producerId, '') AND bucket = OLD._galleryBucket;
  INSERT INTO _GalleryCounts
  SELECT coalesce(':' || NEW.producerId, ''), NEW._galleryBucket, 1 WHERE NEW._galleryBucket IS NOT NULL
  ON CONFLICT(source, bucket) DO UPDATE SET n = n + 1;
END;

INSERT INTO _GalleryCounts
SELECT coalesce(':' || producerId, ''), _galleryBucket, count(*)
FROM Post WHERE _galleryBucket IS NOT NULL GROUP BY 1, 2;

CREATE TRIGGER _GalleryCounts_Post_insert AFTER INSERT ON Post
WHEN NEW._galleryBucket IS NOT NULL BEGIN
  INSERT INTO _GalleryCounts VALUES (coalesce(':' || NEW.producerId, ''), NEW._galleryBucket, 1)
  ON CONFLICT(source, bucket) DO UPDATE SET n = n + 1;
END;

CREATE TRIGGER _GalleryCounts_Post_delete AFTER DELETE ON Post
WHEN OLD._galleryBucket IS NOT NULL BEGIN
  UPDATE _GalleryCounts SET n = n - 1
  WHERE source = coalesce(':' || OLD.producerId, '') AND bucket = OLD._galleryBucket;
END;

CREATE TRIGGER _GalleryCounts_Post_update AFTER UPDATE OF producerId, deletedAt, status ON Post
WHEN OLD.producerId IS NOT NEW.producerId OR OLD._galleryBucket IS NOT NEW._galleryBucket BEGIN
  UPDATE _GalleryCounts SET n = n - 1
  WHERE source = coalesce(':' || OLD.producerId, '') AND bucket = OLD._galleryBucket;
  INSERT INTO _GalleryCounts
  SELECT coalesce(':' || NEW.producerId, ''), NEW._galleryBucket, 1 WHERE NEW._galleryBucket IS NOT NULL
  ON CONFLICT(source, bucket) DO UPDATE SET n = n + 1;
END;
