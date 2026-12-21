/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const up = (pgm) => {
  pgm.sql(`
    ALTER TABLE activities
      ADD COLUMN deleted_with_trip_at timestamptz;
    ALTER TABLE checkins
      ADD COLUMN deleted_with_trip_at timestamptz;

    CREATE INDEX activities_trip_cascade_delete_idx
      ON activities(trip_id, deleted_with_trip_at)
      WHERE deleted_with_trip_at IS NOT NULL;
    CREATE INDEX checkins_trip_cascade_delete_idx
      ON checkins(trip_id, deleted_with_trip_at)
      WHERE deleted_with_trip_at IS NOT NULL;
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const down = (pgm) => {
  pgm.sql(`
    ALTER TABLE checkins DROP COLUMN deleted_with_trip_at;
    ALTER TABLE activities DROP COLUMN deleted_with_trip_at;
  `);
};
