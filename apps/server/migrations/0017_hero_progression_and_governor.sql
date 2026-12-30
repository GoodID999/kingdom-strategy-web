-- Legacy heroes keep their delivered base stats. New recruits snapshot the signed template.
ALTER TABLE heroes
  ADD COLUMN IF NOT EXISTS talent_attack integer NOT NULL DEFAULT 0 CHECK (talent_attack >= 0),
  ADD COLUMN IF NOT EXISTS talent_defense integer NOT NULL DEFAULT 0 CHECK (talent_defense >= 0),
  ADD COLUMN IF NOT EXISTS talent_internal integer NOT NULL DEFAULT 0 CHECK (talent_internal >= 0),
  ADD COLUMN IF NOT EXISTS growth_milli integer NOT NULL DEFAULT 1000 CHECK (growth_milli > 0),
  ADD COLUMN IF NOT EXISTS allocated_attack integer NOT NULL DEFAULT 0 CHECK (allocated_attack >= 0),
  ADD COLUMN IF NOT EXISTS allocated_defense integer NOT NULL DEFAULT 0 CHECK (allocated_defense >= 0),
  ADD COLUMN IF NOT EXISTS allocated_internal integer NOT NULL DEFAULT 0 CHECK (allocated_internal >= 0),
  ADD COLUMN IF NOT EXISTS unassigned_carry_ms integer NOT NULL DEFAULT 0 CHECK (unassigned_carry_ms >= 0);

ALTER TABLE cities
  ADD COLUMN IF NOT EXISTS governor_hero_id uuid_v7,
  ADD COLUMN IF NOT EXISTS governor_assigned_at timestamptz,
  ADD COLUMN IF NOT EXISTS governor_xp_settled_at timestamptz,
  ADD COLUMN IF NOT EXISTS governor_xp_carry_ms integer NOT NULL DEFAULT 0 CHECK (governor_xp_carry_ms >= 0);

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='heroes'::regclass AND conname='hero_points_budget') THEN
    ALTER TABLE heroes ADD CONSTRAINT hero_points_budget CHECK
      (allocated_attack::bigint + allocated_defense + allocated_internal <= (level - 1) * 3);
  END IF;
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='cities'::regclass AND conname='city_governor') THEN
    ALTER TABLE cities ADD CONSTRAINT city_governor FOREIGN KEY (world_id,player_id,governor_hero_id)
      REFERENCES heroes(world_id,player_id,hero_id),
      ADD CONSTRAINT governor_term CHECK (
        (governor_hero_id IS NULL AND governor_assigned_at IS NULL AND governor_xp_settled_at IS NULL AND governor_xp_carry_ms=0)
        OR (governor_hero_id IS NOT NULL AND city_map_status='on_map' AND governor_assigned_at IS NOT NULL
          AND governor_xp_settled_at IS NOT NULL AND governor_xp_settled_at>=governor_assigned_at));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS one_governor_term ON cities(governor_hero_id) WHERE governor_hero_id IS NOT NULL;

-- Both paths serialize on the same hero before checking the opposite assignment.
CREATE OR REPLACE FUNCTION check_hero_duty() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME='teams' THEN
    PERFORM hero_id FROM heroes WHERE hero_id=NEW.hero_id FOR UPDATE;
    IF EXISTS (SELECT FROM cities WHERE governor_hero_id=NEW.hero_id) THEN
      RAISE EXCEPTION 'HERO_IS_GOVERNOR' USING ERRCODE='23514';
    END IF;
  ELSE
    PERFORM hero_id FROM heroes WHERE hero_id=NEW.governor_hero_id FOR UPDATE;
    IF EXISTS (SELECT FROM teams WHERE hero_id=NEW.governor_hero_id AND status<>'disbanded') THEN
      RAISE EXCEPTION 'HERO_ASSIGNED' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER team_duty BEFORE INSERT OR UPDATE OF hero_id,status ON teams
  FOR EACH ROW WHEN (NEW.hero_id IS NOT NULL AND NEW.status<>'disbanded') EXECUTE FUNCTION check_hero_duty();
CREATE OR REPLACE TRIGGER city_duty BEFORE INSERT OR UPDATE OF governor_hero_id ON cities
  FOR EACH ROW WHEN (NEW.governor_hero_id IS NOT NULL) EXECUTE FUNCTION check_hero_duty();

INSERT INTO shop_catalog_items(sku_id,category,name,description,rarity,icon_asset_id,currency,unit_price,
  limit_type,limit_max,max_per_purchase,rewards_jsonb,sort_order)
VALUES ('stat-reset','gold_shop','屬性重置券','重置一名英雄的配點，返還全部已分配的自由點數。',
  'rare','ui.icon.nav.hero','gold',1500,'weekly',3,3,'[{"itemId":"statResetScroll","quantity":1}]',11)
ON CONFLICT (sku_id) DO NOTHING;
