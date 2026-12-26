CREATE TABLE player_technologies (
  world_id uuid_v7 NOT NULL,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds(world_id),
  player_id uuid_v7 NOT NULL,
  tech_key text NOT NULL CHECK (tech_key <> ''),
  level integer NOT NULL CHECK (level >= 0),
  updated_at timestamptz NOT NULL,
  income_through timestamptz,
  income_carry integer NOT NULL DEFAULT 0 CHECK (income_carry BETWEEN 0 AND 3599999),
  PRIMARY KEY (world_id,player_id,tech_key),
  FOREIGN KEY (world_id,player_id) REFERENCES players(world_id,player_id)
);

CREATE TABLE research_queues (
  queue_id uuid_v7 PRIMARY KEY,
  world_id uuid_v7 NOT NULL,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds(world_id),
  player_id uuid_v7 NOT NULL,
  tech_key text NOT NULL CHECK (tech_key <> ''),
  from_level integer NOT NULL CHECK (from_level >= 0),
  to_level integer NOT NULL CHECK (to_level = from_level + 1),
  cost_snapshot_jsonb jsonb NOT NULL CHECK (jsonb_typeof(cost_snapshot_jsonb)='array'),
  duration_seconds integer NOT NULL CHECK (duration_seconds > 0),
  started_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN ('in_progress','completed','cancelled')),
  completed_at timestamptz,
  cancelled_at timestamptz,
  CHECK (ends_at = started_at + duration_seconds * interval '1 second'),
  CHECK ((status='completed') = (completed_at IS NOT NULL) AND (completed_at IS NULL OR completed_at=ends_at)),
  CHECK ((status='cancelled') = (cancelled_at IS NOT NULL) AND
         (cancelled_at IS NULL OR cancelled_at>=started_at AND cancelled_at<ends_at)),
  FOREIGN KEY (world_id,player_id) REFERENCES players(world_id,player_id)
);
CREATE UNIQUE INDEX one_active_research ON research_queues(world_id,player_id) WHERE status='in_progress';
CREATE INDEX research_due ON research_queues(ends_at,queue_id) WHERE status='in_progress';

CREATE TABLE research_action_idempotency (
  world_id uuid_v7 NOT NULL,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds(world_id),
  player_id uuid_v7 NOT NULL,
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 128),
  action_type text NOT NULL CHECK (action_type IN ('start','cancel')),
  request_hash text NOT NULL,
  status text NOT NULL CHECK (status IN ('processing','completed')),
  http_status integer,
  response_jsonb jsonb,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (world_id,player_id,idempotency_key),
  FOREIGN KEY (world_id,player_id) REFERENCES players(world_id,player_id),
  CHECK ((status='processing' AND http_status IS NULL AND response_jsonb IS NULL)
    OR (status='completed' AND http_status IS NOT NULL AND http_status IN (200,400,409) AND response_jsonb IS NOT NULL))
);
