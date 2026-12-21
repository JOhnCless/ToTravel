/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const up = (pgm) => {
  pgm.sql(`
    CREATE TABLE places (
      id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      source             text NOT NULL,
      source_place_id    text,
      name               text NOT NULL,
      address            text,
      city               text,
      province           text,
      coordinate_system  text NOT NULL,
      location           geography(Point, 4326) NOT NULL,
      raw_payload        jsonb,
      created_at         timestamptz NOT NULL DEFAULT now()
    );

    -- 同一外部来源的地点不重复入库；手工地点不强制
    CREATE UNIQUE INDEX places_source_external_uq
      ON places(source, source_place_id)
      WHERE source_place_id IS NOT NULL;

    CREATE INDEX places_location_gix ON places USING GIST(location);
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const down = (pgm) => {
  pgm.sql(`
    DROP TABLE IF EXISTS places;
  `);
};
