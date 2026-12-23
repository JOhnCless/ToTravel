/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const up = (pgm) => {
  pgm.sql(`
    CREATE UNIQUE INDEX memberships_active_trip_owner_uq
      ON memberships(trip_id)
      WHERE active AND role = 'owner';

    CREATE INDEX audit_events_actor_user_idx
      ON audit_events(actor_user_id);
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const down = (pgm) => {
  pgm.sql(`
    DROP INDEX IF EXISTS audit_events_actor_user_idx;
    DROP INDEX IF EXISTS memberships_active_trip_owner_uq;
  `);
};
