-- One player is one lord in a world. An absent skill is level zero.
ALTER TABLE players
  ADD COLUMN allocated_skill_points integer NOT NULL DEFAULT 0,
  ADD COLUMN free_skill_points integer GENERATED ALWAYS AS (level-1-allocated_skill_points) STORED,
  ADD CONSTRAINT lord_progression CHECK (level BETWEEN 1 AND 60 AND allocated_skill_points BETWEEN 0 AND level-1);

-- Rebase permanent renown without demoting a legacy grant.
UPDATE players p SET level=greatest(p.level,(
  SELECT max(l) FROM generate_series(1,60) l WHERE 40*(l-1)+5*(l-1)*l<=a.balance
)) FROM asset_balances a WHERE a.world_id=p.world_id AND a.player_id=p.player_id AND a.bucket='renown';

CREATE TABLE lord_skills (
  world_id uuid_v7 NOT NULL,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  lord_id uuid_v7 NOT NULL,
  skill_id text NOT NULL CHECK (skill_id ~ '^(infantry|archer|cavalry|mage)-(atk|def-(infantry|archer|cavalry|mage))$'),
  level integer NOT NULL CHECK (level >= 0 AND level <= 10),
  PRIMARY KEY (world_id,lord_id,skill_id),
  FOREIGN KEY (world_id,lord_id) REFERENCES players(world_id,player_id)
);

-- Apply deltas to the same locked budget row even for concurrent inserts of different skills.
CREATE FUNCTION charge_lord_points() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='UPDATE' AND (OLD.world_id,OLD.lord_id,OLD.skill_id,OLD.origin_world_id)
      IS DISTINCT FROM (NEW.world_id,NEW.lord_id,NEW.skill_id,NEW.origin_world_id) THEN
    RAISE EXCEPTION 'Immutable skill identity' USING ERRCODE='23514';
  END IF;
  UPDATE players SET allocated_skill_points=allocated_skill_points+coalesce(NEW.level,0)-coalesce(OLD.level,0)
    WHERE world_id=coalesce(NEW.world_id,OLD.world_id) AND player_id=coalesce(NEW.lord_id,OLD.lord_id);
  RETURN NULL;
END $$;
CREATE TRIGGER lord_budget AFTER INSERT OR UPDATE OR DELETE ON lord_skills
  FOR EACH ROW EXECUTE FUNCTION charge_lord_points();
CREATE TRIGGER preserve_budget BEFORE TRUNCATE ON lord_skills
  FOR EACH STATEMENT EXECUTE FUNCTION reject_history_change();

CREATE FUNCTION check_lord_points() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT allocated_skill_points FROM players WHERE world_id=NEW.world_id AND player_id=NEW.player_id)
     <> (SELECT coalesce(sum(level),0) FROM lord_skills WHERE world_id=NEW.world_id AND lord_id=NEW.player_id) THEN
    RAISE EXCEPTION 'Invalid skill budget' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER verify_lord_budget AFTER INSERT OR UPDATE OF allocated_skill_points ON players
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_lord_points();

CREATE TABLE lord_salary_claims (
  world_id uuid_v7 NOT NULL,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  lord_id uuid_v7 NOT NULL,
  day_id date NOT NULL,
  claimed_at timestamptz NOT NULL,
  level integer NOT NULL CHECK (level BETWEEN 1 AND 60),
  amount integer NOT NULL CHECK (amount>0),
  event_id uuid_v7 NOT NULL UNIQUE,
  PRIMARY KEY (world_id,lord_id,day_id),
  CHECK (day_id=(claimed_at AT TIME ZONE 'Asia/Taipei')::date),
  FOREIGN KEY (world_id,lord_id,event_id) REFERENCES domain_events(world_id,player_id,event_id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE TRIGGER immutable_salary BEFORE UPDATE OR DELETE OR TRUNCATE ON lord_salary_claims
  FOR EACH STATEMENT EXECUTE FUNCTION reject_history_change();

ALTER TABLE battle_participants ADD COLUMN lord_skills jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(lord_skills)='object');
CREATE TRIGGER immutable_battle_skills BEFORE UPDATE OF lord_skills ON battle_participants
  FOR EACH ROW WHEN (OLD.lord_skills IS DISTINCT FROM NEW.lord_skills) EXECUTE FUNCTION reject_history_change();

INSERT INTO shop_catalog_items(sku_id,category,name,description,rarity,icon_asset_id,currency,unit_price,
  limit_type,limit_max,max_per_purchase,rewards_jsonb,sort_order)
VALUES ('lord-skill-reset','gold_shop','領主技能重置券','重置全部領主技能，返還已配技能點。',
  'rare','ui.icon.item.lord-skill-reset-ticket','gold',2000,'weekly',3,3,'[{"itemId":"lord-skill-reset","quantity":1}]',12);
