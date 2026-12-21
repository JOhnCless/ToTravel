/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const up = (pgm) => {
  pgm.sql(`
    CREATE TABLE checkins (
      id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      trip_id            uuid NOT NULL REFERENCES trips(id),
      trip_day_id        uuid REFERENCES trip_days(id),
      activity_id        uuid REFERENCES activities(id),
      type               checkin_type NOT NULL,
      title              text NOT NULL,
      note               text,
      rating             smallint,
      place_id           uuid NOT NULL REFERENCES places(id),
      occurred_on        date NOT NULL,
      occurred_time_local time NOT NULL,
      occurred_timezone  text NOT NULL,
      occurred_at        timestamptz NOT NULL,
      created_by         uuid NOT NULL REFERENCES users(id),
      created_at         timestamptz NOT NULL DEFAULT now(),
      updated_at         timestamptz NOT NULL DEFAULT now(),
      updated_by         uuid REFERENCES users(id),
      version            integer NOT NULL DEFAULT 1,
      deleted_at         timestamptz,
      deleted_by         uuid REFERENCES users(id),
      purge_after        timestamptz,
      CONSTRAINT checkins_rating_range_ck
        CHECK (rating IS NULL OR rating BETWEEN 1 AND 5)
    );

    CREATE INDEX checkins_active_trip_time_idx
      ON checkins(trip_id, occurred_on)
      WHERE deleted_at IS NULL;

    CREATE TABLE checkin_photos (
      id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      checkin_id      uuid NOT NULL REFERENCES checkins(id),
      storage_bucket  text NOT NULL,
      object_key      text NOT NULL,
      mime_type       text NOT NULL,
      size_bytes      bigint NOT NULL,
      width           integer,
      height          integer,
      sort_order      integer NOT NULL,
      status          photo_status NOT NULL,
      created_at      timestamptz NOT NULL DEFAULT now()
    );

    CREATE INDEX checkin_photos_checkin_idx
      ON checkin_photos(checkin_id, sort_order);

    CREATE INDEX checkin_photos_status_idx
      ON checkin_photos(status)
      WHERE status IN ('pending', 'failed');

    CREATE TABLE checkin_companions (
      id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      checkin_id     uuid NOT NULL REFERENCES checkins(id),
      membership_id  uuid NOT NULL REFERENCES memberships(id)
    );

    CREATE UNIQUE INDEX checkin_companions_uq
      ON checkin_companions(checkin_id, membership_id);
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const down = (pgm) => {
  pgm.sql(`
    DROP TABLE IF EXISTS checkin_companions;
    DROP TABLE IF EXISTS checkin_photos;
    DROP TABLE IF EXISTS checkins;
  `);
};
