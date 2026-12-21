/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const up = (pgm) => {
  pgm.sql(`
    ALTER TABLE places
      ADD COLUMN trip_id uuid REFERENCES trips(id),
      ADD COLUMN created_by uuid REFERENCES users(id);

    DROP INDEX places_source_external_uq;
    CREATE UNIQUE INDEX places_trip_source_external_uq
      ON places(trip_id, source, source_place_id)
      WHERE trip_id IS NOT NULL AND source_place_id IS NOT NULL;
    CREATE INDEX places_trip_idx ON places(trip_id) WHERE trip_id IS NOT NULL;
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const down = (pgm) => {
  pgm.sql(`
    DROP INDEX places_trip_idx;
    DROP INDEX places_trip_source_external_uq;
    CREATE UNIQUE INDEX places_source_external_uq
      ON places(source, source_place_id)
      WHERE source_place_id IS NOT NULL;
    ALTER TABLE places DROP COLUMN created_by;
    ALTER TABLE places DROP COLUMN trip_id;
  `);
};
