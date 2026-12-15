ALTER TABLE worlds
  ADD COLUMN chunk_width integer CHECK (chunk_width BETWEEN 1 AND map_width),
  ADD COLUMN chunk_height integer CHECK (chunk_height BETWEEN 1 AND map_height);

-- Sparse configured cells. A region name authorizes geography, not a player's private objects.
CREATE TABLE map_cells (
  cell_id uuid_v7 PRIMARY KEY,
  world_id uuid_v7 NOT NULL REFERENCES worlds,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  region_id text NOT NULL CHECK (btrim(region_id) <> ''),
  x integer NOT NULL CHECK (x >= 0),
  y integer NOT NULL CHECK (y >= 0),
  terrain_id text NOT NULL,
  road_ids text[] NOT NULL DEFAULT '{}',
  is_open boolean NOT NULL DEFAULT false,
  allows_city boolean NOT NULL DEFAULT false,
  allows_field boolean NOT NULL DEFAULT false,
  occupant_id uuid_v7,
  occupancy_version integer NOT NULL DEFAULT 0 CHECK (occupancy_version >= 0),
  UNIQUE (world_id, cell_id),
  UNIQUE (world_id, x, y)
);
CREATE INDEX landing_candidates ON map_cells (world_id, region_id, cell_id)
  WHERE is_open AND allows_city AND occupant_id IS NULL;

CREATE VIEW open_map_cells AS
  SELECT c.*, c.x / w.region_width AS region_x, c.y / w.region_height AS region_y,
         c.x / coalesce(w.chunk_width, w.region_width) AS chunk_x,
         c.y / coalesce(w.chunk_height, w.region_height) AS chunk_y
    FROM map_cells c JOIN worlds w USING (world_id)
   WHERE c.is_open AND c.region_id = ANY(w.open_regions)
     AND c.x < w.map_width AND c.y < w.map_height;

CREATE FUNCTION check_map_bounds() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM worlds WHERE world_id = NEW.world_id
                 AND NEW.x < map_width AND NEW.y < map_height FOR SHARE) THEN
    RAISE EXCEPTION 'Outside world bounds' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER check_coordinates BEFORE INSERT OR UPDATE OF world_id, x, y ON map_cells
  FOR EACH ROW EXECUTE FUNCTION check_map_bounds();

ALTER TABLE cities ADD CONSTRAINT city_cell
  FOREIGN KEY (world_id, cell_id) REFERENCES map_cells (world_id, cell_id);

CREATE TABLE fields (
  target_id uuid_v7 PRIMARY KEY,
  world_id uuid_v7 NOT NULL REFERENCES worlds,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  player_id uuid_v7 NOT NULL,
  origin_city_id uuid_v7 NOT NULL,
  cell_id uuid_v7 NOT NULL,
  kind text NOT NULL CHECK (kind IN ('gold','resource')),
  template_id text NOT NULL CHECK (btrim(template_id) <> ''),
  tier integer NOT NULL CHECK (tier > 0),
  guard_snapshot jsonb NOT NULL,
  spawned_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL CHECK (expires_at > spawned_at),
  retired_at timestamptz CHECK (retired_at >= spawned_at),
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  FOREIGN KEY (world_id, player_id, origin_city_id) REFERENCES cities (world_id, player_id, city_id),
  FOREIGN KEY (world_id, cell_id) REFERENCES map_cells (world_id, cell_id)
);
CREATE UNIQUE INDEX live_field ON fields (world_id, cell_id) WHERE retired_at IS NULL;
CREATE TRIGGER preserve_field_history BEFORE DELETE OR TRUNCATE ON fields
  FOR EACH STATEMENT EXECUTE FUNCTION reject_history_change();
CREATE TRIGGER preserve_field_identity BEFORE UPDATE OF target_id, world_id, cell_id, player_id,
  origin_city_id, spawned_at, expires_at ON fields FOR EACH STATEMENT EXECUTE FUNCTION reject_history_change();
CREATE TRIGGER preserve_retired_field BEFORE UPDATE ON fields
  FOR EACH ROW WHEN (OLD.retired_at IS NOT NULL) EXECUTE FUNCTION reject_history_change();

-- Serialize both kinds of occupancy on the same row, including direct SQL writes.
CREATE FUNCTION change_occupancy() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  entity uuid;
  previous_cell uuid;
  next_cell uuid;
BEGIN
  IF TG_TABLE_NAME = 'cities' THEN
    IF TG_OP <> 'INSERT' THEN
      previous_cell := OLD.cell_id;
      entity := OLD.city_id;
    END IF;
    IF TG_OP <> 'DELETE' THEN
      entity := NEW.city_id;
      next_cell := NEW.cell_id;
    END IF;
  ELSE
    entity := NEW.target_id;
    IF TG_OP = 'UPDATE' THEN previous_cell := OLD.cell_id; END IF;
    IF NEW.retired_at IS NULL THEN next_cell := NEW.cell_id; END IF;
  END IF;
  IF previous_cell IS NOT DISTINCT FROM next_cell THEN RETURN NULL; END IF;
  IF previous_cell IS NOT NULL THEN
    UPDATE map_cells SET occupant_id = NULL, occupancy_version = occupancy_version + 1
      WHERE cell_id = previous_cell AND occupant_id = entity;
    IF NOT FOUND THEN RAISE EXCEPTION 'Occupancy mismatch'; END IF;
  END IF;
  IF next_cell IS NOT NULL THEN
    UPDATE map_cells c SET occupant_id = entity, occupancy_version = occupancy_version + 1
      FROM worlds w WHERE c.world_id = w.world_id AND w.world_id = NEW.world_id
        AND c.cell_id = next_cell AND c.occupant_id IS NULL AND c.is_open
        AND c.x < w.map_width AND c.y < w.map_height AND c.region_id = ANY(w.open_regions)
        AND CASE WHEN TG_TABLE_NAME = 'cities' THEN c.allows_city ELSE c.allows_field END;
    IF NOT FOUND THEN RAISE EXCEPTION 'Cell unavailable' USING ERRCODE = '23514'; END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER city_occupancy AFTER INSERT OR DELETE OR UPDATE OF cell_id ON cities
  FOR EACH ROW EXECUTE FUNCTION change_occupancy();
CREATE TRIGGER field_occupancy AFTER INSERT OR UPDATE OF retired_at ON fields
  FOR EACH ROW EXECUTE FUNCTION change_occupancy();

ALTER TABLE outbox ADD COLUMN delivered_to text[] NOT NULL DEFAULT '{}';
CREATE INDEX outbox_player_pending ON outbox (world_id, player_id) WHERE published_at IS NULL;
