-- An asset is an immutable identity. Only the ledger supplies its quantity.
CREATE TABLE assets (
  asset_id uuid_v7 PRIMARY KEY,
  world_id uuid_v7 NOT NULL,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  player_id uuid_v7 NOT NULL,
  city_id uuid_v7,
  team_id uuid_v7,
  bucket text NOT NULL CHECK (bucket IN (
    'currency', 'item', 'renown', 'resource', 'manpower',
    'standby', 'formation', 'wounded', 'treatment', 'dead'
  )),
  asset_key text NOT NULL CHECK (btrim(asset_key) <> ''),
  quality text,
  spec_id text,
  tradeable boolean,
  expires_at timestamptz,
  created_at timestamptz NOT NULL,
  CHECK ((bucket IN ('currency', 'item', 'renown')) = (city_id IS NULL)),
  CHECK ((bucket = 'formation') = (team_id IS NOT NULL)),
  CHECK (bucket <> 'currency' OR asset_key IN ('gold', 'premium', 'guild_coin')),
  CHECK (bucket <> 'resource' OR asset_key IN ('wood', 'stone', 'iron', 'food')),
  CHECK (bucket NOT IN ('manpower', 'renown') OR asset_key = bucket),
  CHECK (bucket = 'item' OR
    (quality IS NULL AND spec_id IS NULL AND tradeable IS NULL AND expires_at IS NULL)),
  UNIQUE NULLS NOT DISTINCT
    (world_id, player_id, city_id, bucket, asset_key, team_id, quality, spec_id, tradeable, expires_at),
  UNIQUE (world_id, player_id, asset_id),
  UNIQUE (world_id, asset_id, bucket),
  FOREIGN KEY (world_id, player_id) REFERENCES players (world_id, player_id),
  FOREIGN KEY (world_id, player_id, city_id) REFERENCES cities (world_id, player_id, city_id),
  FOREIGN KEY (world_id, player_id, city_id, team_id) REFERENCES teams (world_id, player_id, city_id, team_id)
);

CREATE TABLE resource_production (
  asset_id uuid_v7 PRIMARY KEY,
  world_id uuid_v7 NOT NULL,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  bucket text GENERATED ALWAYS AS ('resource'::text) STORED,
  capacity bigint NOT NULL CHECK (capacity >= 0),
  rate_numerator bigint NOT NULL CHECK (rate_numerator >= 0),
  rate_denominator bigint NOT NULL CHECK (rate_denominator > 0),
  carry bigint NOT NULL DEFAULT 0 CHECK (carry >= 0 AND carry < rate_denominator),
  settled_through timestamptz NOT NULL,
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  updated_at timestamptz NOT NULL,
  FOREIGN KEY (world_id, asset_id, bucket) REFERENCES assets (world_id, asset_id, bucket)
);

CREATE TABLE domain_events (
  event_id uuid_v7 PRIMARY KEY,
  world_id uuid_v7 NOT NULL,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  player_id uuid_v7 NOT NULL,
  request_id text NOT NULL CHECK (btrim(request_id) <> ''),
  kind text NOT NULL,
  reason_code text NOT NULL CHECK (btrim(reason_code) <> ''),
  config_version text NOT NULL,
  committed_revision integer NOT NULL CHECK (committed_revision > 0),
  occurred_at timestamptz NOT NULL,
  result_snapshot jsonb NOT NULL CHECK (jsonb_typeof(result_snapshot) = 'object'),
  line_count integer GENERATED ALWAYS AS (coalesce(jsonb_array_length(result_snapshot->'lines'), 0)) STORED,
  UNIQUE (world_id, player_id, event_id, line_count),
  UNIQUE (world_id, player_id, event_id),
  UNIQUE (world_id, player_id, request_id),
  UNIQUE (world_id, player_id, committed_revision),
  FOREIGN KEY (world_id, player_id) REFERENCES players (world_id, player_id)
);

CREATE TABLE outbox (
  event_id uuid_v7 PRIMARY KEY,
  world_id uuid_v7 NOT NULL,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  player_id uuid_v7 NOT NULL,
  occurred_at timestamptz NOT NULL,
  published_at timestamptz,
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  updated_at timestamptz NOT NULL,
  FOREIGN KEY (world_id, player_id, event_id) REFERENCES domain_events (world_id, player_id, event_id)
);
CREATE INDEX outbox_pending ON outbox (world_id, occurred_at, event_id) WHERE published_at IS NULL;

-- Different requests may resolve to the very same entitlement.
CREATE TABLE operation_receipts (
  operation_id uuid_v7 PRIMARY KEY,
  world_id uuid_v7 NOT NULL,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  player_id uuid_v7 NOT NULL,
  request_id text NOT NULL CHECK (btrim(request_id) <> ''),
  payload_hash text NOT NULL,
  expected_revision integer NOT NULL CHECK (expected_revision >= 0),
  event_id uuid_v7 NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (world_id, player_id, request_id),
  UNIQUE (world_id, player_id, request_id, event_id),
  FOREIGN KEY (world_id, player_id, event_id) REFERENCES domain_events (world_id, player_id, event_id)
);
ALTER TABLE domain_events ADD CONSTRAINT event_requires_receipt
  FOREIGN KEY (world_id, player_id, request_id, event_id)
  REFERENCES operation_receipts (world_id, player_id, request_id, event_id)
  DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE main_quests (
  quest_id uuid_v7 PRIMARY KEY,
  world_id uuid_v7 NOT NULL,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  player_id uuid_v7 NOT NULL,
  definition_id text NOT NULL,
  progress integer NOT NULL DEFAULT 0 CHECK (progress >= 0),
  achieved_at timestamptz,
  grant_id uuid_v7 UNIQUE,
  claimed_at timestamptz,
  reward_snapshot jsonb,
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  updated_at timestamptz NOT NULL,
  UNIQUE (world_id, player_id, definition_id),
  CHECK ((grant_id IS NULL AND claimed_at IS NULL AND reward_snapshot IS NULL)
      OR (grant_id IS NOT NULL AND claimed_at IS NOT NULL AND reward_snapshot IS NOT NULL
          AND achieved_at IS NOT NULL AND claimed_at >= achieved_at)),
  FOREIGN KEY (world_id, player_id) REFERENCES players (world_id, player_id),
  FOREIGN KEY (world_id, player_id, grant_id) REFERENCES domain_events (world_id, player_id, event_id)
);

-- Each line inherits its reason, request, version and evidence from an immutable event.
-- The predecessor FK proves continuity without a second mutable balance table.
CREATE TABLE asset_ledger (
  entry_id uuid_v7 PRIMARY KEY,
  world_id uuid_v7 NOT NULL,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  player_id uuid_v7 NOT NULL,
  asset_id uuid_v7 NOT NULL,
  event_id uuid_v7 NOT NULL,
  line_count integer NOT NULL,
  line_no integer NOT NULL CHECK (line_no BETWEEN 1 AND line_count),
  revision integer NOT NULL CHECK (revision > 0),
  signed_delta bigint NOT NULL CHECK (signed_delta <> 0),
  balance_after bigint NOT NULL CHECK (balance_after >= 0),
  previous_revision integer GENERATED ALWAYS AS (nullif(revision - 1, 0)) STORED,
  previous_balance bigint GENERATED ALWAYS AS (balance_after - signed_delta) STORED,
  effective_at timestamptz NOT NULL,
  CHECK (revision <> 1 OR balance_after = signed_delta),
  UNIQUE (event_id, line_no),
  UNIQUE (event_id, asset_id),
  UNIQUE (asset_id, revision),
  UNIQUE (asset_id, revision, balance_after),
  FOREIGN KEY (asset_id, previous_revision, previous_balance)
    REFERENCES asset_ledger (asset_id, revision, balance_after),
  FOREIGN KEY (world_id, player_id, asset_id) REFERENCES assets (world_id, player_id, asset_id),
  FOREIGN KEY (world_id, player_id, event_id, line_count)
    REFERENCES domain_events (world_id, player_id, event_id, line_count)
);

-- Fill every allowed line number from the snapshot before the event INSERT returns.
-- UNIQUE (event_id, line_no) then prevents appending extra entries to a past event.
CREATE FUNCTION enqueue_domain_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO asset_ledger (entry_id, world_id, origin_world_id, player_id, asset_id, event_id,
                            line_count, line_no, revision, signed_delta, balance_after, effective_at)
    SELECT (line->>'entryId')::uuid, NEW.world_id, NEW.origin_world_id, NEW.player_id,
           (line->>'assetId')::uuid, NEW.event_id, NEW.line_count, ordinal,
           (line->>'revision')::integer, (line->>'delta')::bigint, (line->>'balanceAfter')::bigint, NEW.occurred_at
    FROM jsonb_array_elements(NEW.result_snapshot->'lines') WITH ORDINALITY AS entries(line, ordinal);
  INSERT INTO outbox (event_id, world_id, origin_world_id, player_id, occurred_at, updated_at)
    VALUES (NEW.event_id, NEW.world_id, NEW.origin_world_id, NEW.player_id, NEW.occurred_at, NEW.occurred_at);
  RETURN NEW;
END $$;
CREATE TRIGGER enqueue_event AFTER INSERT ON domain_events
  FOR EACH ROW EXECUTE FUNCTION enqueue_domain_event();

CREATE VIEW asset_balances AS
  SELECT a.*, coalesce(last_line.balance_after, 0) AS balance, coalesce(last_line.revision, 0) AS revision,
         coalesce(last_line.effective_at, a.created_at) AS updated_at
  FROM assets a LEFT JOIN LATERAL (
    SELECT balance_after, revision, effective_at FROM asset_ledger
    WHERE asset_id = a.asset_id ORDER BY revision DESC LIMIT 1
  ) last_line ON true;

CREATE FUNCTION reject_history_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Immutable history: %', TG_TABLE_NAME USING ERRCODE = '55000';
END $$;
CREATE TRIGGER immutable_assets BEFORE UPDATE OR DELETE OR TRUNCATE ON assets
  FOR EACH STATEMENT EXECUTE FUNCTION reject_history_change();
CREATE TRIGGER immutable_ledger BEFORE UPDATE OR DELETE OR TRUNCATE ON asset_ledger
  FOR EACH STATEMENT EXECUTE FUNCTION reject_history_change();
CREATE TRIGGER immutable_events BEFORE UPDATE OR DELETE OR TRUNCATE ON domain_events
  FOR EACH STATEMENT EXECUTE FUNCTION reject_history_change();
CREATE TRIGGER immutable_receipts BEFORE UPDATE OR DELETE OR TRUNCATE ON operation_receipts
  FOR EACH STATEMENT EXECUTE FUNCTION reject_history_change();
CREATE TRIGGER immutable_grant BEFORE UPDATE OR DELETE ON main_quests
  FOR EACH ROW WHEN (OLD.grant_id IS NOT NULL) EXECUTE FUNCTION reject_history_change();
