/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const up = (pgm) => {
  pgm.sql(`
    ALTER TABLE sessions
      ADD COLUMN family_id uuid DEFAULT gen_random_uuid(),
      ADD COLUMN access_token_hash text,
      ADD COLUMN access_expires_at timestamptz,
      ADD COLUMN replaced_by_session_id uuid REFERENCES sessions(id);

    UPDATE sessions SET family_id = id WHERE family_id IS NULL;
    ALTER TABLE sessions ALTER COLUMN family_id SET NOT NULL;

    CREATE INDEX sessions_family_idx ON sessions(family_id);
    CREATE UNIQUE INDEX sessions_access_token_uq
      ON sessions(access_token_hash) WHERE access_token_hash IS NOT NULL;
    CREATE UNIQUE INDEX sessions_replaced_by_uq
      ON sessions(replaced_by_session_id) WHERE replaced_by_session_id IS NOT NULL;
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const down = (pgm) => {
  pgm.sql(`
    ALTER TABLE sessions
      DROP COLUMN replaced_by_session_id,
      DROP COLUMN access_expires_at,
      DROP COLUMN access_token_hash,
      DROP COLUMN family_id;
  `);
};
