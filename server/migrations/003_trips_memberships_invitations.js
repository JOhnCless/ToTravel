/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const up = (pgm) => {
  pgm.sql(`
    CREATE TABLE trips (
      id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      name              text NOT NULL,
      destination_name  text NOT NULL,
      start_date        date NOT NULL,
      end_date          date NOT NULL CHECK (end_date >= start_date),
      archived_at       timestamptz,
      archived_by       uuid REFERENCES users(id),
      created_by        uuid NOT NULL REFERENCES users(id),
      created_at        timestamptz NOT NULL DEFAULT now(),
      updated_at        timestamptz NOT NULL DEFAULT now(),
      version           integer NOT NULL DEFAULT 1,
      deleted_at        timestamptz,
      deleted_by        uuid REFERENCES users(id),
      purge_after       timestamptz
    );

    CREATE INDEX trips_active_dates_idx
      ON trips(start_date, end_date)
      WHERE deleted_at IS NULL;

    CREATE TABLE memberships (
      id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      trip_id     uuid NOT NULL REFERENCES trips(id),
      user_id     uuid NOT NULL REFERENCES users(id),
      role        membership_role NOT NULL,
      active      boolean NOT NULL DEFAULT true,
      joined_at   timestamptz NOT NULL DEFAULT now(),
      left_at     timestamptz,
      left_by     uuid REFERENCES users(id),
      created_at  timestamptz NOT NULL DEFAULT now()
    );

    -- 每次旅行同一用户最多一条有效成员关系
    CREATE UNIQUE INDEX memberships_active_trip_user_uq
      ON memberships(trip_id, user_id)
      WHERE active;

    CREATE INDEX memberships_active_user_idx
      ON memberships(user_id)
      WHERE active;

    CREATE TABLE invitations (
      id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      trip_id           uuid NOT NULL REFERENCES trips(id),
      token_hash        text NOT NULL UNIQUE,
      inviter_user_id   uuid NOT NULL REFERENCES users(id),
      applicant_user_id uuid REFERENCES users(id),
      status            invitation_status NOT NULL DEFAULT 'pending',
      responded_by      uuid REFERENCES users(id),
      created_at        timestamptz NOT NULL DEFAULT now(),
      responded_at      timestamptz,
      expires_at        timestamptz NOT NULL
    );

    CREATE INDEX invitations_trip_idx ON invitations(trip_id, created_at DESC);
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const down = (pgm) => {
  pgm.sql(`
    DROP TABLE IF EXISTS invitations;
    DROP TABLE IF EXISTS memberships;
    DROP TABLE IF EXISTS trips;
  `);
};
