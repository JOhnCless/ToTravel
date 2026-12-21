/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const up = (pgm) => {
  pgm.sql(`
    CREATE TABLE trip_days (
      id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      trip_id     uuid NOT NULL REFERENCES trips(id),
      trip_date   date NOT NULL,
      created_at  timestamptz NOT NULL DEFAULT now()
    );

    CREATE UNIQUE INDEX trip_days_trip_date_uq
      ON trip_days(trip_id, trip_date);

    CREATE TABLE activities (
      id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      trip_id      uuid NOT NULL REFERENCES trips(id),
      trip_day_id  uuid NOT NULL REFERENCES trip_days(id),
      title        text NOT NULL,
      note         text,
      place_id     uuid REFERENCES places(id),
      start_time   time,
      end_time     time,
      sort_order   integer NOT NULL,
      created_by   uuid NOT NULL REFERENCES users(id),
      created_at   timestamptz NOT NULL DEFAULT now(),
      updated_at   timestamptz NOT NULL DEFAULT now(),
      updated_by   uuid REFERENCES users(id),
      version      integer NOT NULL DEFAULT 1,
      deleted_at   timestamptz,
      deleted_by   uuid REFERENCES users(id),
      purge_after  timestamptz
    );

    CREATE INDEX activities_active_day_idx
      ON activities(trip_day_id, sort_order)
      WHERE deleted_at IS NULL;

    CREATE INDEX activities_active_trip_idx
      ON activities(trip_id)
      WHERE deleted_at IS NULL;
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const down = (pgm) => {
  pgm.sql(`
    DROP TABLE IF EXISTS activities;
    DROP TABLE IF EXISTS trip_days;
  `);
};
