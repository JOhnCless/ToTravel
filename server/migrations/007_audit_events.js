/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const up = (pgm) => {
  pgm.sql(`
    CREATE TABLE audit_events (
      id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      trip_id         uuid REFERENCES trips(id),
      actor_user_id   uuid REFERENCES users(id),
      actor_display   jsonb,
      action          text NOT NULL,
      object_type     audit_object_type NOT NULL,
      object_id       uuid,
      before          jsonb,
      after           jsonb,
      request_id      text,
      created_at      timestamptz NOT NULL DEFAULT now()
    );

    CREATE INDEX audit_events_trip_time_idx
      ON audit_events(trip_id, created_at DESC);

    CREATE INDEX audit_events_object_idx
      ON audit_events(object_type, object_id);
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const down = (pgm) => {
  pgm.sql(`
    DROP TABLE IF EXISTS audit_events;
  `);
};
