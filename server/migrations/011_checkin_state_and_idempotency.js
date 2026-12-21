/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const up = (pgm) => {
  pgm.sql(`
    CREATE TYPE checkin_status AS ENUM ('draft', 'published');

    ALTER TABLE checkins
      ADD COLUMN status checkin_status NOT NULL DEFAULT 'published';
    ALTER TABLE checkins
      ALTER COLUMN status DROP DEFAULT;

    DROP INDEX checkins_active_trip_time_idx;
    CREATE INDEX checkins_active_trip_time_idx
      ON checkins(trip_id, occurred_on)
      WHERE deleted_at IS NULL AND status = 'published';

    CREATE TABLE idempotency_records (
      user_id           uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      endpoint          text NOT NULL CHECK (char_length(endpoint) BETWEEN 1 AND 200),
      idempotency_key   text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 1 AND 128),
      request_hash      text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
      response_status   integer CHECK (response_status BETWEEN 100 AND 599),
      response_body     jsonb,
      created_at        timestamptz NOT NULL DEFAULT now(),
      completed_at      timestamptz,
      PRIMARY KEY (user_id, endpoint, idempotency_key),
      CONSTRAINT idempotency_records_completion_ck CHECK (
        (response_status IS NULL AND completed_at IS NULL)
        OR (response_status IS NOT NULL AND completed_at IS NOT NULL)
      )
    );

    CREATE INDEX idempotency_records_created_at_idx
      ON idempotency_records(created_at);
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const down = (pgm) => {
  pgm.sql(`
    DROP TABLE idempotency_records;

    DROP INDEX checkins_active_trip_time_idx;
    CREATE INDEX checkins_active_trip_time_idx
      ON checkins(trip_id, occurred_on)
      WHERE deleted_at IS NULL;

    ALTER TABLE checkins DROP COLUMN status;
    DROP TYPE checkin_status;
  `);
};
