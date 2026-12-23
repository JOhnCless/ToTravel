/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const up = (pgm) => {
  pgm.sql(`
    ALTER TABLE audit_events DROP CONSTRAINT audit_events_trip_id_fkey;
    ALTER TABLE audit_events
      ADD CONSTRAINT audit_events_trip_id_fkey
      FOREIGN KEY (trip_id) REFERENCES trips(id) ON DELETE SET NULL;

    CREATE TABLE cleanup_runs (
      id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      trigger_source  text NOT NULL CHECK (trigger_source IN ('manual', 'scheduled')),
      status          text NOT NULL CHECK (
        status IN ('running', 'completed', 'completed_with_errors', 'skipped', 'interrupted', 'failed')
      ),
      batch_size      integer NOT NULL CHECK (batch_size > 0),
      max_batches     integer NOT NULL CHECK (max_batches > 0),
      scanned_count   integer NOT NULL DEFAULT 0 CHECK (scanned_count >= 0),
      purged_count    integer NOT NULL DEFAULT 0 CHECK (purged_count >= 0),
      failed_count    integer NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
      skipped_count   integer NOT NULL DEFAULT 0 CHECK (skipped_count >= 0),
      started_at      timestamptz NOT NULL DEFAULT now(),
      finished_at     timestamptz
    );

    CREATE TABLE cleanup_failures (
      object_type     text NOT NULL CHECK (
        object_type IN ('trip', 'activity', 'checkin', 'checkin_photo')
      ),
      object_id       uuid NOT NULL,
      trip_id         uuid NOT NULL,
      stage           text NOT NULL CHECK (stage IN ('storage', 'database')),
      error_code      text NOT NULL CHECK (
        error_code IN ('OBJECT_STORAGE_DELETE_FAILED', 'STORAGE_BUCKET_MISMATCH', 'DATABASE_PURGE_FAILED')
      ),
      attempt_count   integer NOT NULL CHECK (attempt_count > 0),
      next_retry_at   timestamptz NOT NULL,
      last_run_id     uuid REFERENCES cleanup_runs(id) ON DELETE SET NULL,
      first_failed_at timestamptz NOT NULL DEFAULT now(),
      last_failed_at  timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (object_type, object_id)
    );

    CREATE INDEX cleanup_failures_retry_idx ON cleanup_failures(next_retry_at);
    CREATE INDEX cleanup_runs_started_at_idx ON cleanup_runs(started_at DESC);

    CREATE INDEX trips_expired_cleanup_idx
      ON trips(purge_after, id)
      WHERE deleted_at IS NOT NULL;
    CREATE INDEX activities_expired_cleanup_idx
      ON activities(purge_after, id)
      WHERE deleted_at IS NOT NULL;
    CREATE INDEX checkins_expired_cleanup_idx
      ON checkins(purge_after, id)
      WHERE deleted_at IS NOT NULL;
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const down = (pgm) => {
  pgm.sql(`
    DROP INDEX checkins_expired_cleanup_idx;
    DROP INDEX activities_expired_cleanup_idx;
    DROP INDEX trips_expired_cleanup_idx;
    DROP TABLE cleanup_failures;
    DROP TABLE cleanup_runs;

    ALTER TABLE audit_events DROP CONSTRAINT audit_events_trip_id_fkey;
    ALTER TABLE audit_events
      ADD CONSTRAINT audit_events_trip_id_fkey
      FOREIGN KEY (trip_id) REFERENCES trips(id);
  `);
};
