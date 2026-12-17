-- Reuse the owner keys from 0001 and the immutable formation bucket from 0002.
ALTER TABLE heroes
  ADD COLUMN display_name text NOT NULL,
  ADD COLUMN role text NOT NULL CHECK (role IN ('vanguard','guard','admin')),
  ADD COLUMN level_cap integer NOT NULL CHECK (level_cap >= level),
  ADD COLUMN attack integer NOT NULL CHECK (attack >= 0),
  ADD COLUMN defense integer NOT NULL CHECK (defense >= 0),
  ADD COLUMN administration numeric NOT NULL CHECK (administration >= 0),
  ADD COLUMN command numeric NOT NULL CHECK (command > 0),
  ADD COLUMN capacity integer NOT NULL CHECK (capacity > 0),
  ADD COLUMN skills jsonb NOT NULL CHECK (jsonb_typeof(skills)='array' AND jsonb_array_length(skills)=10),
  ADD COLUMN equipment jsonb NOT NULL DEFAULT '[null,null,null,null,null,null,null,null]'
    CHECK (jsonb_typeof(equipment)='array' AND jsonb_array_length(equipment)=8);

CREATE TABLE hero_snapshots (
  snapshot_id uuid_v7 PRIMARY KEY,
  world_id uuid_v7 NOT NULL,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  player_id uuid_v7 NOT NULL,
  day_key date NOT NULL,
  bracket_id text NOT NULL,
  config_version text NOT NULL,
  cause text NOT NULL CHECK (cause IN ('daily','invitation')),
  generated_at timestamptz NOT NULL,
  expired_at timestamptz CHECK (expired_at >= generated_at),
  UNIQUE (world_id,player_id,snapshot_id),
  FOREIGN KEY (world_id,player_id) REFERENCES players (world_id,player_id)
);
CREATE UNIQUE INDEX current_hero_snapshot ON hero_snapshots (world_id,player_id) WHERE expired_at IS NULL;

CREATE TABLE hero_candidates (
  candidate_id uuid_v7 PRIMARY KEY,
  world_id uuid_v7 NOT NULL,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  player_id uuid_v7 NOT NULL,
  snapshot_id uuid_v7 NOT NULL,
  slot_index smallint NOT NULL CHECK (slot_index BETWEEN 0 AND 9),
  terms jsonb NOT NULL CHECK (terms ?& ARRAY['template','gold','attack','defense','administration','command','capacity','skills']
    AND jsonb_array_length(terms->'skills')=10),
  hero_id uuid_v7 UNIQUE,
  UNIQUE (snapshot_id,slot_index),
  FOREIGN KEY (world_id,player_id,snapshot_id) REFERENCES hero_snapshots (world_id,player_id,snapshot_id),
  FOREIGN KEY (world_id,player_id,hero_id) REFERENCES heroes (world_id,player_id,hero_id)
);
CREATE TRIGGER fixed_candidate_terms BEFORE UPDATE OF candidate_id,world_id,origin_world_id,player_id,
  snapshot_id,slot_index,terms ON hero_candidates FOR EACH STATEMENT EXECUTE FUNCTION reject_history_change();
CREATE TRIGGER hired_once BEFORE UPDATE OR DELETE ON hero_candidates
  FOR EACH ROW WHEN (OLD.hero_id IS NOT NULL) EXECUTE FUNCTION reject_history_change();

ALTER TABLE teams DROP CONSTRAINT teams_hero_id_key,
  ADD COLUMN status text NOT NULL DEFAULT 'idle'
    CHECK (status IN ('idle','marching','returning','garrisoned','battling','disbanded')),
  ADD COLUMN capacity integer NOT NULL CHECK (capacity > 0);
CREATE UNIQUE INDEX one_active_command ON teams (hero_id)
  WHERE hero_id IS NOT NULL AND status <> 'disbanded';
CREATE TRIGGER fixed_command BEFORE UPDATE ON teams FOR EACH ROW
  WHEN (OLD.status='disbanded' OR (OLD.hero_id IS DISTINCT FROM NEW.hero_id
    AND NOT (OLD.status='idle' AND NEW.status='disbanded' AND NEW.hero_id IS NULL)))
  EXECUTE FUNCTION reject_history_change();

-- No second mutable copy of troop quantities.
CREATE VIEW formation_units AS
  SELECT world_id,origin_world_id,player_id,city_id,team_id,asset_id,asset_key AS unit_id,balance AS healthy_count
    FROM asset_balances WHERE bucket='formation';
