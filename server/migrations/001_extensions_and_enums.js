/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const up = (pgm) => {
  pgm.sql(`
    CREATE EXTENSION IF NOT EXISTS postgis;

    CREATE TYPE user_status AS ENUM ('active', 'cancelled');

    CREATE TYPE membership_role AS ENUM ('owner', 'member');

    CREATE TYPE invitation_status AS ENUM (
      'pending',
      'approved',
      'rejected',
      'revoked',
      'expired'
    );

    CREATE TYPE checkin_type AS ENUM ('food', 'attraction');

    CREATE TYPE photo_status AS ENUM ('pending', 'uploaded', 'failed', 'purged');

    CREATE TYPE audit_object_type AS ENUM (
      'trip',
      'membership',
      'invitation',
      'trip_day',
      'activity',
      'checkin',
      'checkin_photo',
      'account'
    );
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const down = (pgm) => {
  pgm.sql(`
    DROP TYPE IF EXISTS audit_object_type;
    DROP TYPE IF EXISTS photo_status;
    DROP TYPE IF EXISTS checkin_type;
    DROP TYPE IF EXISTS invitation_status;
    DROP TYPE IF EXISTS membership_role;
    DROP TYPE IF EXISTS user_status;
  `);
};
