ALTER TABLE players
  ADD COLUMN tutorial_status text NOT NULL DEFAULT 'open' CHECK (tutorial_status IN ('open','dismissed','completed')),
  ADD COLUMN tutorial_dismissed_at timestamptz,
  ADD COLUMN tutorial_completed_at timestamptz,
  ADD COLUMN daily_unlocked_at timestamptz,
  ADD CHECK (tutorial_status <> 'dismissed' OR tutorial_dismissed_at IS NOT NULL),
  ADD CHECK (tutorial_status <> 'completed' OR tutorial_completed_at IS NOT NULL);

ALTER TABLE main_quests ADD COLUMN reset_window text NOT NULL DEFAULT 'permanent' CHECK (reset_window='permanent');

CREATE TABLE growth_quests (
  quest_id uuid_v7 PRIMARY KEY,
  world_id uuid_v7 NOT NULL,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  player_id uuid_v7 NOT NULL,
  definition_id text NOT NULL,
  reset_window text NOT NULL,
  progress integer NOT NULL CHECK (progress>0),
  source_events uuid[] NOT NULL,
  achieved_at timestamptz,
  claimed_at timestamptz,
  grant_id uuid_v7 UNIQUE,
  reward_snapshot jsonb,
  claimed_config_version text GENERATED ALWAYS AS (reward_snapshot->>'configVersion') STORED,
  UNIQUE (player_id,definition_id,reset_window),
  CHECK ((definition_id ~ '^S[0-9]{2}$' AND reset_window='permanent')
    OR (definition_id ~ '^D[0-9]{2}$' AND reset_window ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$')),
  CHECK ((grant_id IS NULL AND claimed_at IS NULL AND reward_snapshot IS NULL)
    OR (grant_id IS NOT NULL AND claimed_at IS NOT NULL AND reward_snapshot IS NOT NULL
      AND achieved_at IS NOT NULL AND claimed_at>=achieved_at)),
  FOREIGN KEY (world_id,player_id) REFERENCES players(world_id,player_id),
  FOREIGN KEY (world_id,player_id,grant_id) REFERENCES domain_events(world_id,player_id,event_id)
);
CREATE TRIGGER immutable_growth_grant BEFORE UPDATE OR DELETE ON growth_quests
  FOR EACH ROW WHEN (OLD.grant_id IS NOT NULL) EXECUTE FUNCTION reject_history_change();

-- Each piece is also a distinct item identity in the append-only asset ledger.
CREATE TABLE hero_equipment (
  equipment_instance_id uuid_v7 PRIMARY KEY,
  world_id uuid_v7 NOT NULL,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  player_id uuid_v7 NOT NULL,
  template_id text NOT NULL,
  slot_type text NOT NULL CHECK (slot_type IN ('weapon','helm','armor','boots','cloak','charm','mount','seal')),
  equipped_hero_id uuid_v7,
  UNIQUE (equipped_hero_id,slot_type),
  FOREIGN KEY (world_id,player_id,equipment_instance_id) REFERENCES assets(world_id,player_id,asset_id),
  FOREIGN KEY (world_id,player_id,equipped_hero_id) REFERENCES heroes(world_id,player_id,hero_id)
);
CREATE INDEX lord_equipment ON hero_equipment(world_id,player_id);

-- Preserve the ten-slot WO-012 JSON and expose a canonical origin without duplicating it.
CREATE FUNCTION valid_hero_skills(slots jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT count(*)=count(DISTINCT s->>'family') AND count(*)<=10
    AND count(*) FILTER (WHERE (s->>'source') IN ('innate','learned') AND s->'tier' IN ('1','2','3'))=count(*)
    FROM jsonb_array_elements(slots) s WHERE s<>'null'
$$;
ALTER TABLE heroes ADD CHECK (valid_hero_skills(skills));
CREATE VIEW hero_skill_slots AS
  SELECT world_id,origin_world_id,player_id,hero_id,slot_index,skill->>'family' AS family,
    (skill->>'tier')::int AS tier,
    CASE skill->>'source' WHEN 'innate' THEN 'innate' ELSE 'acquired' END AS origin
  FROM heroes CROSS JOIN LATERAL jsonb_array_elements(skills) WITH ORDINALITY AS s(skill,slot_index)
  WHERE skill<>'null';

-- A defeated formation is cleared only when its last healthy unit has left the ledger.
DROP TRIGGER fixed_command ON teams;
CREATE TRIGGER fixed_command BEFORE UPDATE ON teams FOR EACH ROW
  WHEN (OLD.status='disbanded' OR (OLD.hero_id IS DISTINCT FROM NEW.hero_id
    AND NOT (OLD.status IN ('idle','returning') AND NEW.status='disbanded' AND NEW.hero_id IS NULL)))
  EXECUTE FUNCTION reject_history_change();

-- Replay historical facts once for the new tracks. Main achievements are write-once.
UPDATE players SET quest_cursor=NULL WHERE quest_cursor IS NOT NULL;
