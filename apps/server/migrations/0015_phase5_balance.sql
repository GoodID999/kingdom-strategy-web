-- Existing purchases retain their receipts. Scope future permanent limits to the recipient city.
ALTER TABLE cities DROP CONSTRAINT cities_march_bonus_check,
  ADD CONSTRAINT cities_march_bonus_check CHECK (march_bonus BETWEEN 0 AND 2);
UPDATE shop_purchase_limits l SET cycle_key='permanent:'||p.main_city_id
  FROM players p WHERE l.world_id=p.world_id AND l.player_id=p.player_id
  AND l.sku_id='march' AND l.cycle_key='permanent';

UPDATE shop_catalog_items s SET unit_price=v.price, limit_type=v.period, limit_max=v.units,
  max_per_purchase=v.batch, discount_percent=CASE WHEN original_price IS NOT NULL
    THEN floor(100.0*(original_price-v.price)/original_price)::integer END,
  description=CASE WHEN s.sku_id='march' THEN '當前城出征上限 3 → 5 隊，每次永久增加 1 隊，限購 2 次。'
    ELSE description END, revision=revision+1
FROM (VALUES
  ('food',1500,'daily',3,3), ('iron',1800,'daily',1,1), ('materials',1500,'daily',2,2),
  ('refresh',900,'daily',5,5), ('attack',1800,'daily',1,1), ('armor',3000,'weekly',2,2),
  ('command',2200,'daily',1,1), ('armory',7500,'weekly',1,1), ('guard',1800,'daily',1,1),
  ('stone',500,'weekly',21,10), ('weekly',180,'weekly',2,2), ('growth',720,'weekly',1,1),
  ('starter',120,'permanent',1,1), ('hero',480,'weekly',1,1), ('siege',195,'weekly',2,2),
  ('support',200,'weekly',2,2), ('treatment',120,'daily',3,3), ('march',500,'permanent',2,1),
  ('treatment-gold',3500,'daily',2,2), ('care',180,'weekly',2,2), ('construction',300,'weekly',2,2)
) AS v(sku,price,period,units,batch) WHERE s.sku_id=v.sku;

ALTER TABLE npc_cities ALTER COLUMN listing_fee_rate_pct SET DEFAULT 2;
UPDATE npc_cities SET city_tax_rate_pct=5, listing_fee_rate_pct=2;
UPDATE worlds SET config_version='p4-release-9de92cd902be212c' WHERE config_version='p4-release-8f52778d4ed2ed4e';
