/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const up = (pgm) => {
  pgm.sql(`
    ALTER TABLE checkins ADD COLUMN published_at timestamptz;

    ALTER TABLE checkin_photos
      ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now(),
      ADD COLUMN deleted_at timestamptz,
      ADD COLUMN deleted_by uuid REFERENCES users(id),
      ADD COLUMN purge_after timestamptz,
      ADD COLUMN deleted_with_checkin_at timestamptz;

    ALTER TABLE checkin_photos
      ADD CONSTRAINT checkin_photos_size_positive_ck CHECK (size_bytes > 0),
      ADD CONSTRAINT checkin_photos_width_positive_ck CHECK (width IS NULL OR width > 0),
      ADD CONSTRAINT checkin_photos_height_positive_ck CHECK (height IS NULL OR height > 0);

    CREATE UNIQUE INDEX checkin_photos_bucket_key_uq
      ON checkin_photos(storage_bucket, object_key);
    CREATE INDEX checkin_photos_active_checkin_idx
      ON checkin_photos(checkin_id, sort_order, id)
      WHERE deleted_at IS NULL;
    CREATE INDEX checkin_photos_cleanup_idx
      ON checkin_photos(purge_after)
      WHERE deleted_at IS NOT NULL;
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const down = (pgm) => {
  pgm.sql(`
    DROP INDEX checkin_photos_cleanup_idx;
    DROP INDEX checkin_photos_active_checkin_idx;
    DROP INDEX checkin_photos_bucket_key_uq;
    ALTER TABLE checkin_photos
      DROP CONSTRAINT checkin_photos_height_positive_ck,
      DROP CONSTRAINT checkin_photos_width_positive_ck,
      DROP CONSTRAINT checkin_photos_size_positive_ck;
    ALTER TABLE checkin_photos
      DROP COLUMN deleted_with_checkin_at,
      DROP COLUMN purge_after,
      DROP COLUMN deleted_by,
      DROP COLUMN deleted_at,
      DROP COLUMN updated_at;
    ALTER TABLE checkins DROP COLUMN published_at;
  `);
};
