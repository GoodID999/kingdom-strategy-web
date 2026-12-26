ALTER TABLE guilds ADD COLUMN display_name text CHECK (btrim(display_name) <> '');

CREATE TABLE npc_cities (
  city_id uuid_v7 PRIMARY KEY,
  world_id uuid_v7 NOT NULL REFERENCES worlds,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  city_name text NOT NULL DEFAULT '晨星自由市',
  coord_x integer NOT NULL CHECK (coord_x >= 0),
  coord_y integer NOT NULL CHECK (coord_y >= 0),
  is_default boolean NOT NULL DEFAULT false,
  city_tax_rate_pct smallint NOT NULL DEFAULT 5 CHECK (city_tax_rate_pct BETWEEN 0 AND 100),
  listing_fee_rate_pct smallint NOT NULL DEFAULT 5 CHECK (listing_fee_rate_pct BETWEEN 0 AND 100),
  is_safe_zone boolean NOT NULL DEFAULT true,
  owner_guild_id uuid_v7,
  notice_status text NOT NULL DEFAULT '安全區休戰中',
  UNIQUE (world_id,city_id),
  FOREIGN KEY (world_id,owner_guild_id) REFERENCES guilds(world_id,guild_id)
);
CREATE UNIQUE INDEX default_npc_city ON npc_cities(world_id) WHERE is_default;
CREATE FUNCTION check_npc_coordinates() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM worlds WHERE world_id=NEW.world_id
      AND NEW.coord_x<map_width AND NEW.coord_y<map_height FOR SHARE) THEN
    RAISE EXCEPTION 'Outside world bounds' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER check_npc_bounds BEFORE INSERT OR UPDATE OF world_id,coord_x,coord_y ON npc_cities
  FOR EACH ROW EXECUTE FUNCTION check_npc_coordinates();

CREATE TABLE market_orders (
  order_id uuid_v7 PRIMARY KEY,
  world_id uuid_v7 NOT NULL,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  city_id uuid_v7 NOT NULL,
  seller_player_id uuid_v7 NOT NULL,
  seller_name_snapshot text NOT NULL,
  seller_guild_name_snapshot text,
  resource_type text NOT NULL CHECK (resource_type IN ('wood','stone','iron','food')),
  initial_qty bigint NOT NULL CHECK (initial_qty BETWEEN 1 AND 9007199254740991),
  remaining_qty bigint NOT NULL CHECK (remaining_qty BETWEEN 0 AND initial_qty),
  unit_price bigint NOT NULL CHECK (unit_price BETWEEN 1 AND 9007199254740991),
  listing_fee_rate_pct smallint NOT NULL CHECK (listing_fee_rate_pct BETWEEN 0 AND 100),
  status text NOT NULL CHECK (status IN ('active','sold_out','cancelled','expired')),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL CHECK (expires_at > created_at),
  updated_at timestamptz NOT NULL,
  CHECK ((status='active') = (remaining_qty > 0)),
  UNIQUE (world_id,city_id,order_id,seller_player_id,resource_type),
  FOREIGN KEY (world_id,city_id) REFERENCES npc_cities(world_id,city_id),
  FOREIGN KEY (world_id,seller_player_id) REFERENCES players(world_id,player_id)
);
CREATE INDEX market_by_price ON market_orders(world_id,city_id,status,resource_type,unit_price);
CREATE INDEX market_by_seller ON market_orders(world_id,seller_player_id,expires_at) WHERE status='active';
CREATE INDEX market_expiry ON market_orders(expires_at,world_id) WHERE status='active';

CREATE TABLE market_caravans (
  caravan_id uuid_v7 PRIMARY KEY,
  world_id uuid_v7 NOT NULL,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  city_id uuid_v7 NOT NULL,
  order_id uuid_v7 NOT NULL,
  buyer_player_id uuid_v7 NOT NULL,
  seller_player_id uuid_v7 NOT NULL CHECK (seller_player_id <> buyer_player_id),
  resource_type text NOT NULL,
  quantity bigint NOT NULL CHECK (quantity BETWEEN 1 AND 9007199254740991),
  origin_label text NOT NULL,
  dest_label text NOT NULL,
  departed_at timestamptz NOT NULL,
  arrives_at timestamptz NOT NULL CHECK (arrives_at > departed_at),
  status text NOT NULL CHECK (status IN ('in_transit','delivered')),
  delivered_at timestamptz CHECK (delivered_at >= arrives_at),
  CHECK ((status='delivered') = (delivered_at IS NOT NULL)),
  FOREIGN KEY (world_id,buyer_player_id) REFERENCES players(world_id,player_id),
  FOREIGN KEY (world_id,city_id,order_id,seller_player_id,resource_type)
    REFERENCES market_orders(world_id,city_id,order_id,seller_player_id,resource_type)
);
CREATE INDEX market_by_buyer ON market_caravans(world_id,buyer_player_id,status,arrives_at);
CREATE INDEX market_arrivals ON market_caravans(arrives_at) WHERE status='in_transit';

CREATE TABLE market_action_idempotency (
  world_id uuid_v7 NOT NULL,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  player_id uuid_v7 NOT NULL,
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 128),
  action_type text NOT NULL CHECK (action_type IN ('buy','list','cancel')),
  request_hash text NOT NULL,
  status text NOT NULL CHECK (status IN ('processing','completed')),
  http_status integer,
  response_jsonb jsonb,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (world_id,player_id,idempotency_key),
  FOREIGN KEY (world_id,player_id) REFERENCES players(world_id,player_id),
  CHECK ((status='processing' AND http_status IS NULL AND response_jsonb IS NULL)
      OR (status='completed' AND http_status IS NOT NULL AND http_status=200
          AND response_jsonb IS NOT NULL AND jsonb_typeof(response_jsonb)='object'))
);
CREATE TRIGGER immutable_market_receipt BEFORE UPDATE OR DELETE ON market_action_idempotency
  FOR EACH ROW WHEN (OLD.status='completed') EXECUTE FUNCTION reject_history_change();
