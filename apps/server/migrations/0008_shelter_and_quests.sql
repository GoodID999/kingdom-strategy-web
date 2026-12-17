-- Asset identities and their balances already belong to the immutable ledger (0002).
CREATE VIEW city_wounded AS
  SELECT world_id, origin_world_id, player_id, city_id, asset_id, asset_key AS unit_id, balance
    FROM asset_balances WHERE bucket='wounded';
CREATE VIEW lord_items AS
  SELECT world_id, origin_world_id, player_id, asset_id, asset_key AS item_id, balance, expires_at
    FROM asset_balances WHERE bucket='item';

ALTER TABLE cities ADD COLUMN expanded_until timestamptz;
-- A slot belongs to the immutable mixed order. Pre-existing generic jobs without
-- treatment terms are never interpreted as orders that could grant soldiers.
ALTER TABLE city_jobs ADD COLUMN treatment_slot smallint GENERATED ALWAYS AS
  (CASE WHEN kind='treatment' THEN (cost_snapshot->>'slot')::smallint END) STORED,
  ADD CONSTRAINT treatment_terms CHECK (kind <> 'treatment' OR cost_snapshot='{}' OR
    (cost_snapshot ?& ARRAY['troops','slot','cost','manpowerCost'] AND treatment_slot IS NOT NULL
     AND treatment_slot BETWEEN 1 AND 3 AND jsonb_typeof(cost_snapshot->'troops')='object'
     AND cost_snapshot->'troops'<>'{}' AND cost_snapshot->'manpowerCost'='0'));
CREATE UNIQUE INDEX one_treatment_per_slot ON city_jobs (world_id,city_id,treatment_slot)
  WHERE treatment_slot IS NOT NULL AND completed_at IS NULL;
CREATE TRIGGER closed_treatment_job BEFORE UPDATE OR DELETE ON city_jobs
  FOR EACH ROW WHEN (OLD.kind='treatment' AND OLD.completed_at IS NOT NULL)
  EXECUTE FUNCTION reject_history_change();

ALTER TABLE main_quests
  ADD COLUMN unlocked boolean NOT NULL DEFAULT false,
  ADD COLUMN status text GENERATED ALWAYS AS (CASE
    WHEN grant_id IS NOT NULL THEN 'claimed'
    WHEN NOT unlocked THEN 'locked'
    WHEN achieved_at IS NULL THEN 'active' ELSE 'claimable' END) STORED,
  ADD COLUMN claimed_config_version text GENERATED ALWAYS AS (reward_snapshot->>'configVersion') STORED;
CREATE UNIQUE INDEX lifetime_main_quest ON main_quests (player_id,definition_id);
CREATE UNIQUE INDEX single_open_quest ON main_quests (player_id)
  WHERE unlocked AND grant_id IS NULL;
ALTER TABLE main_quests ADD UNIQUE (world_id,player_id,quest_id);

-- One independent outbox cursor per lord. Other subscribers retain their own delivery markers.
ALTER TABLE players ADD COLUMN quest_cursor integer CHECK (quest_cursor >= 0);
CREATE TABLE quest_achievements (
  quest_id uuid_v7 PRIMARY KEY,
  world_id uuid_v7 NOT NULL,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  player_id uuid_v7 NOT NULL,
  event_id uuid_v7 NOT NULL UNIQUE REFERENCES outbox,
  achieved_at timestamptz NOT NULL,
  FOREIGN KEY (world_id,player_id,quest_id) REFERENCES main_quests (world_id,player_id,quest_id),
  FOREIGN KEY (world_id,player_id,event_id) REFERENCES domain_events (world_id,player_id,event_id)
);
CREATE TRIGGER immutable_achievements BEFORE UPDATE OR DELETE OR TRUNCATE ON quest_achievements
  FOR EACH STATEMENT EXECUTE FUNCTION reject_history_change();
