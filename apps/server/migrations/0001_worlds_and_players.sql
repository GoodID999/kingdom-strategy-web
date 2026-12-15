CREATE DOMAIN uuid_v7 AS uuid
  CHECK (substr(VALUE::text, 15, 1) = '7' AND substr(VALUE::text, 20, 1) IN ('8', '9', 'a', 'b'));

CREATE TABLE worlds (
  world_id uuid_v7 PRIMARY KEY,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  code text NOT NULL UNIQUE,
  world_timezone text NOT NULL DEFAULT 'Asia/Taipei',
  map_width integer NOT NULL CHECK (map_width > 0),
  map_height integer NOT NULL CHECK (map_height > 0),
  region_width integer NOT NULL CHECK (region_width BETWEEN 1 AND map_width),
  region_height integer NOT NULL CHECK (region_height BETWEEN 1 AND map_height),
  open_regions text[] NOT NULL CHECK (array_position(open_regions, NULL) IS NULL),
  allow_player_hostility boolean NOT NULL DEFAULT false,
  config_version text NOT NULL CHECK (btrim(config_version) <> ''),
  maintenance_frozen boolean NOT NULL DEFAULT false,
  chat_namespace text UNIQUE,
  system_mail_namespace text UNIQUE,
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  updated_at timestamptz NOT NULL
);

CREATE TABLE accounts (
  account_id uuid_v7 PRIMARY KEY,
  world_id uuid_v7 NOT NULL REFERENCES worlds,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  creation_ip_hash text,
  device_hash text,
  turnstile_verified_at timestamptz,
  gm_blocked_until timestamptz,
  deleted_at timestamptz,
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  updated_at timestamptz NOT NULL
);

CREATE TABLE login_credentials (
  credential_id uuid_v7 PRIMARY KEY,
  world_id uuid_v7 NOT NULL REFERENCES worlds,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  account_id uuid_v7 NOT NULL REFERENCES accounts,
  provider text NOT NULL CHECK (provider IN ('guest', 'email', 'google')),
  subject_hash text NOT NULL CHECK (btrim(subject_hash) <> ''),
  revoked_at timestamptz,
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  updated_at timestamptz NOT NULL,
  UNIQUE (provider, subject_hash)
);
CREATE INDEX credentials_by_account ON login_credentials (account_id);

CREATE TABLE guilds (
  guild_id uuid_v7 PRIMARY KEY,
  world_id uuid_v7 NOT NULL REFERENCES worlds,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  updated_at timestamptz NOT NULL,
  UNIQUE (world_id, guild_id)
);

CREATE TABLE players (
  player_id uuid_v7 PRIMARY KEY,
  world_id uuid_v7 NOT NULL REFERENCES worlds,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  account_id uuid_v7 NOT NULL REFERENCES accounts,
  main_city_id uuid_v7 NOT NULL,
  guild_id uuid_v7,
  level integer NOT NULL DEFAULT 1 CHECK (level > 0),
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  updated_at timestamptz NOT NULL,
  UNIQUE (world_id, account_id),
  UNIQUE (world_id, player_id),
  UNIQUE (world_id, player_id, account_id),
  FOREIGN KEY (world_id, guild_id) REFERENCES guilds (world_id, guild_id)
);

CREATE TABLE player_sessions (
  session_id uuid_v7 PRIMARY KEY,
  world_id uuid_v7 NOT NULL,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  player_id uuid_v7 NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  updated_at timestamptz NOT NULL,
  FOREIGN KEY (world_id, player_id) REFERENCES players (world_id, player_id)
);
CREATE UNIQUE INDEX current_player_session ON player_sessions (world_id, player_id)
  WHERE revoked_at IS NULL;

CREATE TABLE cities (
  city_id uuid_v7 PRIMARY KEY,
  world_id uuid_v7 NOT NULL,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  player_id uuid_v7 NOT NULL,
  account_id uuid_v7 NOT NULL,
  account_slot smallint NOT NULL CHECK (account_slot BETWEEN 1 AND 8),
  city_map_status text NOT NULL CHECK (city_map_status IN ('on_map', 'dormant')),
  cell_id uuid_v7,
  population integer NOT NULL DEFAULT 0 CHECK (population >= 0),
  population_capacity integer NOT NULL DEFAULT 0 CHECK (population_capacity >= 0),
  food_consumption_per_minute numeric NOT NULL DEFAULT 0 CHECK (food_consumption_per_minute >= 0),
  food_debt numeric NOT NULL DEFAULT 0 CHECK (food_debt >= 0),
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  updated_at timestamptz NOT NULL,
  CHECK ((city_map_status = 'on_map') = (cell_id IS NOT NULL)),
  UNIQUE (world_id, cell_id),
  UNIQUE (account_id, account_slot),
  UNIQUE (world_id, player_id, city_id),
  FOREIGN KEY (world_id, player_id, account_id) REFERENCES players (world_id, player_id, account_id)
);
-- Both records are created together. Dormancy releases only the cell.
ALTER TABLE players ADD CONSTRAINT owned_main_city
  FOREIGN KEY (world_id, player_id, main_city_id) REFERENCES cities (world_id, player_id, city_id)
  DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE heroes (
  hero_id uuid_v7 PRIMARY KEY,
  world_id uuid_v7 NOT NULL,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  player_id uuid_v7 NOT NULL,
  template_id text NOT NULL,
  level integer NOT NULL DEFAULT 1 CHECK (level > 0),
  xp numeric NOT NULL DEFAULT 0 CHECK (xp >= 0),
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  updated_at timestamptz NOT NULL,
  UNIQUE (world_id, player_id, hero_id),
  FOREIGN KEY (world_id, player_id) REFERENCES players (world_id, player_id)
);

CREATE TABLE teams (
  team_id uuid_v7 PRIMARY KEY,
  world_id uuid_v7 NOT NULL,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  player_id uuid_v7 NOT NULL,
  city_id uuid_v7 NOT NULL,
  hero_id uuid_v7 UNIQUE,
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  updated_at timestamptz NOT NULL,
  UNIQUE (world_id, player_id, city_id, team_id),
  FOREIGN KEY (world_id, player_id, city_id) REFERENCES cities (world_id, player_id, city_id),
  FOREIGN KEY (world_id, player_id, hero_id) REFERENCES heroes (world_id, player_id, hero_id)
);

CREATE TABLE city_jobs (
  job_id uuid_v7 PRIMARY KEY,
  world_id uuid_v7 NOT NULL,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  player_id uuid_v7 NOT NULL,
  city_id uuid_v7 NOT NULL,
  kind text NOT NULL CHECK (kind IN ('construction', 'training', 'treatment')),
  facility_id uuid_v7 NOT NULL,
  config_version text NOT NULL,
  cost_snapshot jsonb NOT NULL,
  queued_at timestamptz NOT NULL,
  started_at timestamptz,
  ends_at timestamptz,
  completed_at timestamptz,
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  updated_at timestamptz NOT NULL,
  CHECK ((started_at IS NULL) = (ends_at IS NULL)),
  CHECK (kind = 'training' OR started_at IS NOT NULL),
  CHECK (started_at >= queued_at AND ends_at > started_at),
  CHECK (completed_at IS NULL OR (ends_at IS NOT NULL AND completed_at >= ends_at)),
  FOREIGN KEY (world_id, player_id, city_id) REFERENCES cities (world_id, player_id, city_id)
);
CREATE INDEX city_jobs_pending ON city_jobs (world_id, city_id, kind, queued_at, job_id)
  WHERE completed_at IS NULL;

CREATE FUNCTION protect_job_schedule() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.config_version, NEW.cost_snapshot, NEW.queued_at)
      IS DISTINCT FROM (OLD.config_version, OLD.cost_snapshot, OLD.queued_at)
    OR (OLD.started_at IS NOT NULL AND (NEW.started_at, NEW.ends_at)
      IS DISTINCT FROM (OLD.started_at, OLD.ends_at)) THEN
    RAISE EXCEPTION 'Job terms already fixed' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER fixed_job_schedule BEFORE UPDATE ON city_jobs
  FOR EACH ROW EXECUTE FUNCTION protect_job_schedule();
