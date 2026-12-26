-- The catalog is global configuration. Limits and receipts always belong to a lord in one world.
CREATE TABLE shop_catalog_items (
  sku_id text PRIMARY KEY CHECK (sku_id ~ '^[a-z0-9.-]{1,80}$'),
  category text NOT NULL CHECK (category IN ('gold_shop','gem_bundles','healing_expansion')),
  name text NOT NULL CHECK (btrim(name)<>''),
  description text NOT NULL,
  rarity text NOT NULL CHECK (rarity IN ('common','uncommon','rare','epic','legendary')),
  icon_asset_id text NOT NULL,
  currency text NOT NULL CHECK (currency IN ('gold','gem')),
  unit_price integer NOT NULL CHECK (unit_price>0),
  original_price integer CHECK (original_price>unit_price),
  badge_tag text CHECK (badge_tag IN ('HOT','NEW')),
  discount_percent integer CHECK (discount_percent IS NULL OR (discount_percent BETWEEN 1 AND 99 AND original_price IS NOT NULL)),
  limit_type text NOT NULL CHECK (limit_type IN ('none','daily','weekly','permanent','limited')),
  limit_max integer CHECK (limit_max>0),
  max_per_purchase integer NOT NULL CHECK (max_per_purchase>=1),
  starts_at timestamptz,
  ends_at timestamptz,
  rewards_jsonb jsonb NOT NULL CHECK (jsonb_typeof(rewards_jsonb)='array' AND jsonb_array_length(rewards_jsonb)>0),
  sort_order integer NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  revision integer NOT NULL DEFAULT 1 CHECK (revision>0),
  CHECK ((limit_type='none')=(limit_max IS NULL)),
  CHECK (starts_at<ends_at)
);

CREATE TABLE shop_purchase_limits (
  world_id uuid_v7 NOT NULL,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  player_id uuid_v7 NOT NULL,
  sku_id text NOT NULL REFERENCES shop_catalog_items,
  cycle_key text NOT NULL,
  purchased_count bigint NOT NULL DEFAULT 0 CHECK (purchased_count>=0),
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (world_id,player_id,sku_id,cycle_key),
  FOREIGN KEY (world_id,player_id) REFERENCES players(world_id,player_id)
);

CREATE TABLE shop_purchase_idempotency (
  world_id uuid_v7 NOT NULL,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  player_id uuid_v7 NOT NULL,
  idempotency_key text NOT NULL CHECK (btrim(idempotency_key)<>''),
  request_hash text NOT NULL,
  status text NOT NULL CHECK (status IN ('processing','completed')),
  http_status integer,
  response_jsonb jsonb,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (world_id,player_id,idempotency_key),
  FOREIGN KEY (world_id,player_id) REFERENCES players(world_id,player_id),
  CHECK ((status='processing' AND http_status IS NULL AND response_jsonb IS NULL) OR
    (status='completed' AND http_status IS NOT NULL AND response_jsonb IS NOT NULL))
);
CREATE TRIGGER immutable_shop_receipt BEFORE UPDATE OR DELETE ON shop_purchase_idempotency
  FOR EACH ROW WHEN (OLD.status='completed') EXECUTE FUNCTION reject_history_change();

ALTER TABLE cities ADD COLUMN construction_until timestamptz,
  ADD COLUMN march_bonus smallint NOT NULL DEFAULT 0 CHECK (march_bonus BETWEEN 0 AND 1);

INSERT INTO shop_catalog_items
  (sku_id,category,name,description,rarity,icon_asset_id,currency,unit_price,original_price,badge_tag,
   discount_percent,limit_type,limit_max,max_per_purchase,rewards_jsonb,sort_order)
VALUES
  ('food','gold_shop','糧食補給箱 (中)','主城立即獲得糧食 5,000，優先償還欠糧。','uncommon','ui.icon.resource.food',
   'gold',1500,2000,'HOT',25,'daily',3,3,'[{"itemId":"food","quantity":5000}]',1),
  ('iron','gold_shop','鐵礦精煉補給箱','主城立即獲得鐵礦 3,000。','uncommon','ui.icon.resource.iron',
   'gold',1800,null,null,null,'daily',1,1,'[{"itemId":"iron","quantity":3000}]',2),
  ('materials','gold_shop','木石修築補給袋','主城立即獲得木材與石材。','common','ui.icon.resource.wood',
   'gold',1200,null,null,null,'daily',3,3,'[{"itemId":"wood","quantity":1500},{"itemId":"stone","quantity":1500}]',3),
  ('refresh','gold_shop','野地刷新令','用於刷新個人野地。','common','ui.icon.nav.quest',
   'gold',900,null,null,null,'daily',5,5,'[{"itemId":"fieldRefresh","quantity":1}]',4),
  ('attack','gold_shop','初級攻擊術','供英雄學習初級攻擊術。','rare','ui.icon.hud.research',
   'gold',2400,3000,null,20,'daily',2,2,'[{"itemId":"book.attack.1","quantity":1}]',5),
  ('armor','gold_shop','城防護甲','英雄穿戴後提升防禦。','rare','ui.icon.nav.barracks',
   'gold',4500,null,null,null,'weekly',2,2,'[{"itemId":"gear.armor","quantity":1}]',6),
  ('command','gold_shop','初級指揮術','供英雄學習初級指揮術。','rare','ui.icon.hud.research',
   'gold',3200,null,'NEW',null,'daily',2,2,'[{"itemId":"book.command.1","quantity":1}]',7),
  ('armory','gold_shop','王城軍備處特供精銳行軍堅壁防禦與英雄武器護甲綜合戰備補給長箱','含英雄武器、護甲及技能書。','epic','ui.icon.nav.bag',
   'gold',12500,null,null,null,'weekly',1,1,'[{"itemId":"gear.weapon","quantity":1},{"itemId":"gear.armor","quantity":1},{"itemId":"book.guard.1","quantity":1}]',8),
  ('guard','gold_shop','初級防守術','供英雄學習初級防守術。','epic','ui.icon.hud.research',
   'gold',3200,null,null,null,'weekly',2,2,'[{"itemId":"book.guard.1","quantity":1}]',9),
  ('stone','gold_shop','石材補給箱','主城立即獲得石材 1,000。','common','ui.icon.resource.stone',
   'gold',500,null,null,null,'none',null,10,'[{"itemId":"stone","quantity":1000}]',10),
  ('weekly','gem_bundles','每週戰備補給禮包','含治療令、野地刷新令、糧食及技能書。','epic','ui.icon.nav.bag',
   'gem',180,260,'HOT',30,'weekly',2,2,'[{"itemId":"treatmentOrder","quantity":3},{"itemId":"fieldRefresh","quantity":4},{"itemId":"food","quantity":5000},{"itemId":"book.command.1","quantity":1}]',1),
  ('growth','gem_bundles','主城發展成長禮包','主城建設資源。','epic','ui.icon.hud.build',
   'gem',680,null,null,null,'weekly',1,1,'[{"itemId":"wood","quantity":12000},{"itemId":"stone","quantity":12000},{"itemId":"iron","quantity":12000}]',2),
  ('starter','gem_bundles','領主啟程禮包','含武器與技能書。','legendary','ui.icon.nav.hero',
   'gem',120,240,'NEW',50,'permanent',1,1,'[{"itemId":"gear.weapon","quantity":1},{"itemId":"book.attack.1","quantity":1}]',3),
  ('hero','gem_bundles','高階將領培養禮包','含裝備及指揮術技能書。','legendary','ui.icon.nav.ranking',
   'gem',980,null,null,null,'weekly',1,1,'[{"itemId":"gear.armor","quantity":1},{"itemId":"book.command.1","quantity":1},{"itemId":"book.command.2","quantity":1}]',4),
  ('siege','gem_bundles','攻城戰備補給箱','含武器及野地刷新令。','rare','ui.icon.nav.barracks',
   'gem',260,325,null,20,'weekly',2,2,'[{"itemId":"gear.weapon","quantity":2},{"itemId":"fieldRefresh","quantity":3}]',5),
  ('support','gem_bundles','後勤補給禮盒','含糧食及治療令。','uncommon','ui.icon.nav.bag',
   'gem',150,null,null,null,'weekly',3,3,'[{"itemId":"food","quantity":20000},{"itemId":"treatmentOrder","quantity":1}]',6),
  ('treatment','healing_expansion','避難所治療令','於避難所使用，治療槽提升至 3 格，持續 72 小時。','rare','ui.icon.resource.pop',
   'gem',120,null,'HOT',null,'daily',5,5,'[{"itemId":"treatmentOrder","quantity":1}]',1),
  ('march','healing_expansion','行軍編隊擴充','主城同時出征上限永久增加 1 隊，最多 52 隊。','epic','ui.icon.nav.barracks',
   'gem',550,700,null,21,'permanent',1,1,'[{"itemId":"marchExpansion","quantity":1}]',2),
  ('treatment-gold','healing_expansion','治療令（金幣特供）','於避難所使用，治療槽提升至 3 格，持續 72 小時。','uncommon','ui.icon.resource.pop',
   'gold',3500,4500,null,22,'daily',2,2,'[{"itemId":"treatmentOrder","quantity":1}]',3),
  ('care','healing_expansion','避難所治療令組','內含避難所治療令 2 張。','rare','ui.icon.resource.pop',
   'gem',180,null,null,null,'weekly',2,2,'[{"itemId":"treatmentOrder","quantity":2}]',4),
  ('construction','healing_expansion','施工佇列擴充 (72時)','主城可同時施工 5 件，立即生效，最多累積 720 小時。','epic','ui.icon.hud.queue-build',
   'gem',250,null,'NEW',null,'weekly',3,3,'[{"itemId":"constructionOrder","quantity":1}]',5);
