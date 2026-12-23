/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const up = (pgm) => {
  pgm.sql(`
    CREATE INDEX checkins_creator_active_idx
      ON checkins(created_by, id)
      WHERE deleted_at IS NULL;

    CREATE INDEX invitations_applicant_pending_idx
      ON invitations(applicant_user_id, id)
      WHERE status = 'pending';
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const down = (pgm) => {
  pgm.sql(`
    DROP INDEX IF EXISTS invitations_applicant_pending_idx;
    DROP INDEX IF EXISTS checkins_creator_active_idx;
  `);
};
