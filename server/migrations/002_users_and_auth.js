/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const up = (pgm) => {
  pgm.sql(`
    CREATE TABLE users (
      id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      nickname      text NOT NULL,
      avatar_url    text,
      status        user_status NOT NULL DEFAULT 'active',
      cancelled_at  timestamptz,
      created_at    timestamptz NOT NULL DEFAULT now(),
      updated_at    timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE auth_identities (
      id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id           uuid NOT NULL REFERENCES users(id),
      provider          text NOT NULL,
      provider_subject  text NOT NULL,
      created_at        timestamptz NOT NULL DEFAULT now()
    );

    CREATE UNIQUE INDEX auth_identities_provider_subject_uq
      ON auth_identities(provider, provider_subject);

    CREATE TABLE sessions (
      id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id             uuid NOT NULL REFERENCES users(id),
      refresh_token_hash  text NOT NULL UNIQUE,
      created_at          timestamptz NOT NULL DEFAULT now(),
      expires_at          timestamptz NOT NULL,
      revoked_at          timestamptz
    );

    CREATE INDEX sessions_user_idx ON sessions(user_id);
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const down = (pgm) => {
  pgm.sql(`
    DROP TABLE IF EXISTS sessions;
    DROP TABLE IF EXISTS auth_identities;
    DROP TABLE IF EXISTS users;
  `);
};
