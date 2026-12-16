CREATE TABLE city_buildings (
  building_id uuid_v7 PRIMARY KEY,
  world_id uuid_v7 NOT NULL,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  player_id uuid_v7 NOT NULL,
  city_id uuid_v7 NOT NULL,
  slot_id text NOT NULL CHECK (btrim(slot_id) <> ''),
  building_type text NOT NULL CHECK (btrim(building_type) <> ''),
  asset_id text NOT NULL CHECK (btrim(asset_id) <> ''),
  completed_level integer NOT NULL CHECK (completed_level > 0),
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  updated_at timestamptz NOT NULL,
  UNIQUE (world_id, player_id, city_id, slot_id),
  FOREIGN KEY (world_id, player_id, city_id) REFERENCES cities (world_id, player_id, city_id)
);

-- A negative remainder is fractional upkeep. Whole unpaid units live in cities.food_debt.
ALTER TABLE resource_production DROP CONSTRAINT resource_production_check;
ALTER TABLE resource_production ADD CONSTRAINT bounded_carry
  CHECK (carry > -rate_denominator AND carry < rate_denominator);
