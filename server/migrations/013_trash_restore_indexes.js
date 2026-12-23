/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const up = (pgm) => {
  pgm.sql(`
    CREATE INDEX activities_trash_page_idx
      ON activities(trip_id, deleted_at DESC, id DESC)
      WHERE deleted_at IS NOT NULL;
    CREATE INDEX checkins_trash_page_idx
      ON checkins(trip_id, deleted_at DESC, id DESC)
      WHERE deleted_at IS NOT NULL;
    CREATE INDEX checkin_photos_restore_idx
      ON checkin_photos(checkin_id, deleted_with_checkin_at)
      WHERE deleted_at IS NOT NULL;
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const down = (pgm) => {
  pgm.sql(`
    DROP INDEX checkin_photos_restore_idx;
    DROP INDEX checkins_trash_page_idx;
    DROP INDEX activities_trash_page_idx;
  `);
};
