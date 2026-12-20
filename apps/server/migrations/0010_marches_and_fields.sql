-- Keep the 0003 table and its history / cell-occupancy triggers authoritative.
ALTER TABLE fields
  ADD COLUMN owner_player_id uuid_v7,
  ADD COLUMN beneficiary_city_id uuid_v7,
  ADD COLUMN guard_style text CHECK (guard_style IN ('attack','defense')),
  ADD CHECK (beneficiary_city_id IS NULL OR (owner_player_id IS NOT NULL AND kind='resource')),
  ADD FOREIGN KEY (world_id,owner_player_id) REFERENCES players(world_id,player_id),
  ADD FOREIGN KEY (world_id,owner_player_id,beneficiary_city_id) REFERENCES cities(world_id,player_id,city_id);
CREATE VIEW world_fields AS SELECT * FROM fields;
CREATE INDEX fields_expiry ON fields (world_id,expires_at,target_id) WHERE retired_at IS NULL;
CREATE INDEX personal_fields ON fields (world_id,player_id,kind,spawned_at);

ALTER TABLE teams DROP CONSTRAINT teams_status_check,
  ADD CONSTRAINT teams_status_check CHECK (status IN
    ('idle','marching','marching_outbound','returning','garrisoned','battling','disbanded'));

CREATE TABLE marches (
  march_id uuid_v7 PRIMARY KEY,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  world_id uuid_v7 NOT NULL,
  player_id uuid_v7 NOT NULL,
  city_id uuid_v7 NOT NULL,
  formation_id uuid_v7 NOT NULL,
  formation_revision integer NOT NULL CHECK (formation_revision>=0),
  beneficiary_city_id uuid_v7 NOT NULL,
  mission_type text NOT NULL CHECK (mission_type IN ('attack','occupy','garrison','reinforce','return')),
  status text NOT NULL CHECK (status IN ('marching_outbound','battling','garrisoned','returning','completed')),
  origin_x integer NOT NULL CHECK (origin_x>=0),
  origin_y integer NOT NULL CHECK (origin_y>=0),
  target_x integer NOT NULL CHECK (target_x>=0),
  target_y integer NOT NULL CHECK (target_y>=0),
  expected_target_id uuid_v7 NOT NULL,
  battle_id uuid_v7,
  cross_map boolean NOT NULL DEFAULT false,
  speed_cells_per_min numeric NOT NULL CHECK (speed_cells_per_min>0),
  departed_at timestamptz NOT NULL,
  arrives_at timestamptz NOT NULL CHECK (arrives_at>departed_at),
  turnaround_reason text,
  revision integer NOT NULL DEFAULT 0 CHECK (revision>=0),
  FOREIGN KEY (world_id,player_id,city_id,formation_id) REFERENCES teams(world_id,player_id,city_id,team_id),
  FOREIGN KEY (world_id,player_id,beneficiary_city_id) REFERENCES cities(world_id,player_id,city_id),
  FOREIGN KEY (world_id,expected_target_id) REFERENCES fields(world_id,target_id),
  FOREIGN KEY (world_id,battle_id,expected_target_id) REFERENCES battles(world_id,battle_id,target_id),
  CHECK (status<>'battling' OR battle_id IS NOT NULL),
  CHECK (status<>'returning' OR turnaround_reason IS NOT NULL)
);
CREATE UNIQUE INDEX one_live_march ON marches (formation_id) WHERE status<>'completed';
CREATE INDEX marches_due ON marches (world_id,arrives_at,march_id) WHERE status IN ('marching_outbound','returning');
CREATE INDEX marches_by_player ON marches (world_id,player_id,march_id) WHERE status<>'completed';
CREATE TRIGGER fixed_march BEFORE UPDATE ON marches FOR EACH ROW
  WHEN (OLD.status='completed' OR (OLD.march_id,OLD.world_id,OLD.origin_world_id,OLD.player_id,OLD.city_id,
    OLD.formation_id,OLD.expected_target_id,OLD.mission_type,OLD.speed_cells_per_min,OLD.cross_map)
    IS DISTINCT FROM (NEW.march_id,NEW.world_id,NEW.origin_world_id,NEW.player_id,NEW.city_id,
    NEW.formation_id,NEW.expected_target_id,NEW.mission_type,NEW.speed_cells_per_min,NEW.cross_map))
  EXECUTE FUNCTION reject_history_change();

CREATE TABLE field_garrisons (
  garrison_id uuid_v7 PRIMARY KEY,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  world_id uuid_v7 NOT NULL,
  target_id uuid_v7 NOT NULL,
  player_id uuid_v7 NOT NULL,
  origin_city_id uuid_v7 NOT NULL,
  beneficiary_city_id uuid_v7 NOT NULL,
  formation_id uuid_v7 NOT NULL,
  status text NOT NULL CHECK (status IN ('active','withdrawing','released')),
  boost_active boolean NOT NULL,
  garrisoned_at timestamptz NOT NULL,
  released_at timestamptz CHECK (released_at>=garrisoned_at),
  CHECK ((status='active' OR NOT boost_active) AND (status='released')=(released_at IS NOT NULL)),
  FOREIGN KEY (world_id,target_id) REFERENCES fields(world_id,target_id),
  FOREIGN KEY (world_id,player_id,origin_city_id,formation_id) REFERENCES teams(world_id,player_id,city_id,team_id),
  FOREIGN KEY (world_id,player_id,beneficiary_city_id) REFERENCES cities(world_id,player_id,city_id)
);
CREATE UNIQUE INDEX one_live_garrison ON field_garrisons (formation_id) WHERE status<>'released';
CREATE INDEX garrison_benefits ON field_garrisons (world_id,player_id,beneficiary_city_id,target_id) WHERE status='active';
CREATE TRIGGER fixed_garrison BEFORE UPDATE OR DELETE ON field_garrisons FOR EACH ROW
  WHEN (OLD.status='released') EXECUTE FUNCTION reject_history_change();

CREATE TABLE world_field_refills (
  refill_id uuid_v7 PRIMARY KEY,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  world_id uuid_v7 NOT NULL,
  owner_player_id uuid_v7 NOT NULL,
  origin_city_id uuid_v7 NOT NULL,
  role_kind text NOT NULL CHECK (role_kind IN ('goldRefill','resource')),
  previous_target_id uuid_v7 NOT NULL UNIQUE,
  preferred_x integer NOT NULL,
  preferred_y integer NOT NULL,
  scheduled_at timestamptz NOT NULL,
  retry_at timestamptz CHECK (retry_at>=scheduled_at),
  completed_at timestamptz,
  spawned_target_id uuid_v7 UNIQUE,
  CHECK ((completed_at IS NULL)=(spawned_target_id IS NULL) AND spawned_target_id<>previous_target_id),
  FOREIGN KEY (world_id,owner_player_id,origin_city_id) REFERENCES cities(world_id,player_id,city_id),
  FOREIGN KEY (world_id,previous_target_id) REFERENCES fields(world_id,target_id),
  FOREIGN KEY (world_id,spawned_target_id) REFERENCES fields(world_id,target_id)
);
CREATE INDEX refill_due ON world_field_refills (world_id,coalesce(retry_at,scheduled_at),refill_id) WHERE completed_at IS NULL;
CREATE TRIGGER fixed_refill BEFORE UPDATE OR DELETE ON world_field_refills FOR EACH ROW
  WHEN (OLD.completed_at IS NOT NULL) EXECUTE FUNCTION reject_history_change();

-- Item debits live in asset_ledger. This links the immutable receipt to the new identity.
CREATE TABLE field_refreshes (
  refresh_id uuid_v7 PRIMARY KEY,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  world_id uuid_v7 NOT NULL,
  player_id uuid_v7 NOT NULL,
  event_id uuid_v7 NOT NULL UNIQUE,
  target_id uuid_v7 NOT NULL UNIQUE,
  refreshed_at timestamptz NOT NULL,
  FOREIGN KEY (world_id,player_id,event_id) REFERENCES domain_events(world_id,player_id,event_id),
  FOREIGN KEY (world_id,target_id) REFERENCES fields(world_id,target_id)
);
CREATE TRIGGER immutable_refresh BEFORE UPDATE OR DELETE OR TRUNCATE ON field_refreshes
  FOR EACH STATEMENT EXECUTE FUNCTION reject_history_change();
