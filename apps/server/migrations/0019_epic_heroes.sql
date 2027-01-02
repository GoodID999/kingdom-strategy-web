-- The globally unique player is the lord. Keep the alias derived for existing writers.
ALTER TABLE heroes
  ADD COLUMN lord_id uuid_v7 GENERATED ALWAYS AS (player_id) STORED,
  ADD COLUMN is_epic boolean NOT NULL DEFAULT false,
  ADD COLUMN named_hero_id text,
  ADD COLUMN dismissed_at timestamptz,
  ADD CONSTRAINT epic_identity CHECK (is_epic = (named_hero_id IS NOT NULL) AND (NOT is_epic OR dismissed_at IS NULL)),
  ADD UNIQUE (world_id,player_id,named_hero_id,hero_id);
CREATE UNIQUE INDEX unique_named_hero ON heroes(lord_id,named_hero_id) WHERE named_hero_id IS NOT NULL;
CREATE TRIGGER fixed_epic_identity BEFORE UPDATE OF display_name,is_epic,named_hero_id OR DELETE ON heroes
  FOR EACH ROW WHEN (OLD.is_epic) EXECUTE FUNCTION reject_history_change();

CREATE TABLE epic_hero_encounters (
  world_id uuid_v7 NOT NULL,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  lord_id uuid_v7 NOT NULL,
  named_hero_id text NOT NULL,
  affinity integer NOT NULL DEFAULT 0 CHECK (affinity BETWEEN 0 AND 3000),
  last_talk_day text CHECK (last_talk_day ~ '^\d{4}-\d{2}-\d{2}$'),
  persuade_day text CHECK (persuade_day ~ '^\d{4}-\d{2}-\d{2}$'),
  persuade_count_today integer NOT NULL DEFAULT 0 CHECK (persuade_count_today BETWEEN 0 AND 3),
  recruited_hero_id uuid_v7,
  recruited_at timestamptz,
  gift_blocked_until timestamptz,
  revision integer NOT NULL DEFAULT 1 CHECK (revision>0),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (lord_id,named_hero_id),
  CHECK ((recruited_at IS NULL)=(recruited_hero_id IS NULL)),
  FOREIGN KEY (world_id,lord_id) REFERENCES players(world_id,player_id),
  FOREIGN KEY (world_id,lord_id,named_hero_id,recruited_hero_id) REFERENCES heroes(world_id,player_id,named_hero_id,hero_id)
);

CREATE TABLE epic_hero_daily_quotas (
  world_id uuid_v7 NOT NULL,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  lord_id uuid_v7 NOT NULL,
  day_id text NOT NULL CHECK (day_id ~ '^\d{4}-\d{2}-\d{2}$'),
  talk_count integer NOT NULL DEFAULT 0 CHECK (talk_count BETWEEN 0 AND 3),
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (lord_id,day_id),
  FOREIGN KEY (world_id,lord_id) REFERENCES players(world_id,player_id)
);

INSERT INTO shop_catalog_items(sku_id,category,name,description,rarity,icon_asset_id,currency,unit_price,
  limit_type,limit_max,max_per_purchase,rewards_jsonb,sort_order)
SELECT sku,'gold_shop',label,description,rarity,'ui.icon.item.'||sku,'gold',price,'weekly',cap,cap,
  jsonb_build_array(jsonb_build_object('itemId',sku,'quantity',1)),position
FROM (VALUES
  ('epic-pearl','珍珠','贈予奧雷安或塞拉菲娜，好感增加 5。','rare',2000,5,13),
  ('epic-agate','瑪瑙','贈予奧雷安或塞拉菲娜，好感增加 12。','epic',5000,2,14),
  ('epic-moon-dew','月光露','贈予莉雅拉或埃爾德里奇，好感增加 5。','rare',2000,5,15),
  ('epic-silver-leaf','銀葉徽記','贈予莉雅拉或埃爾德里奇，好感增加 12。','epic',5000,2,16),
  ('epic-amber','琥珀','贈予馬爾科或薇拉，好感增加 5。','rare',2000,5,17),
  ('epic-sunstone','日曜石','贈予馬爾科或薇拉，好感增加 12。','epic',5000,2,18),
  ('epic-falcon-feather','隼羽','贈予卡爾剛或扎拉，好感增加 5。','rare',2000,5,19),
  ('epic-star-iron','星隕鐵','贈予卡爾剛或扎拉，好感增加 12。','epic',5000,2,20)
) AS gifts(sku,label,description,rarity,price,cap,position);
