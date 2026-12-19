-- Private fields stay private even in a world that permits player hostility.
ALTER TABLE fields ADD COLUMN contested boolean NOT NULL DEFAULT false,
  ADD UNIQUE (world_id, target_id);
ALTER TABLE cities ADD UNIQUE (world_id, city_id);

CREATE TABLE battles (
  battle_id uuid_v7 PRIMARY KEY,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  world_id uuid_v7 NOT NULL REFERENCES worlds,
  target_id uuid_v7 NOT NULL,
  target_kind text NOT NULL CHECK (target_kind IN ('field','city')),
  field_template_id text,
  field_id uuid_v7 GENERATED ALWAYS AS (CASE WHEN target_kind='field' THEN target_id END) STORED,
  target_city_id uuid_v7 GENERATED ALWAYS AS (CASE WHEN target_kind='city' THEN target_id END) STORED,
  status text NOT NULL CHECK (status IN ('active','resolved')),
  battle_seed bigint NOT NULL CHECK (battle_seed BETWEEN 0 AND 4294967295),
  config_version text NOT NULL CHECK (btrim(config_version)<>''),
  started_at timestamptz NOT NULL,
  deadline_at timestamptz NOT NULL CHECK (deadline_at>started_at),
  next_segment_at timestamptz CHECK (next_segment_at>started_at),
  current_segment integer NOT NULL DEFAULT 0 CHECK (current_segment>=0),
  engine_state_json jsonb NOT NULL CHECK (jsonb_typeof(engine_state_json)='object'
    AND engine_state_json ?& ARRAY['battleId','targetId','segment','teams','replayEvents','battleSeed']
    AND engine_state_json->>'battleId'=battle_id::text AND engine_state_json->>'targetId'=target_id::text
    AND (engine_state_json->>'segment')::integer=current_segment
    AND (engine_state_json->>'battleSeed')::bigint=battle_seed),
  winner_side text CHECK (winner_side IN ('attacker','defender')),
  revision integer NOT NULL DEFAULT 0 CHECK (revision>=0),
  CHECK ((status='active')=(winner_side IS NULL) AND (status='active')=(next_segment_at IS NOT NULL)),
  CHECK ((target_kind='field')=(field_template_id IS NOT NULL)),
  UNIQUE (world_id,battle_id),
  UNIQUE (world_id,battle_id,target_id),
  FOREIGN KEY (world_id,field_id) REFERENCES fields (world_id,target_id),
  FOREIGN KEY (world_id,target_city_id) REFERENCES cities (world_id,city_id)
);
CREATE UNIQUE INDEX one_battle_at_target ON battles (world_id,target_kind,target_id) WHERE status='active';
CREATE INDEX battles_due ON battles (world_id,least(next_segment_at,deadline_at),battle_id) WHERE status='active';
CREATE TRIGGER preserve_battle_terms BEFORE UPDATE ON battles FOR EACH ROW
  WHEN (OLD.status='resolved' OR NEW.deadline_at<OLD.deadline_at OR NEW.current_segment<OLD.current_segment
    OR (NEW.battle_id,NEW.target_id,NEW.target_kind,NEW.started_at,NEW.field_template_id,NEW.battle_seed)
    IS DISTINCT FROM (OLD.battle_id,OLD.target_id,OLD.target_kind,OLD.started_at,OLD.field_template_id,OLD.battle_seed))
  EXECUTE FUNCTION reject_history_change();

CREATE TABLE battle_participants (
  participant_id uuid_v7 PRIMARY KEY,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  world_id uuid_v7 NOT NULL,
  battle_id uuid_v7 NOT NULL,
  side text NOT NULL CHECK (side IN ('attacker','defender')),
  participant_type text NOT NULL CHECK (participant_type IN ('player','npc')),
  player_id uuid_v7,
  city_id uuid_v7,
  formation_id uuid_v7,
  joined_segment integer NOT NULL CHECK (joined_segment>0),
  exited_segment integer CHECK (exited_segment>=0),
  exit_reason text CHECK (exit_reason IN ('eliminated','resolved')),
  initial_troops_json jsonb NOT NULL CHECK (jsonb_typeof(initial_troops_json)='object'),
  current_troops_json jsonb NOT NULL CHECK (jsonb_typeof(current_troops_json)='object'),
  wounded_returned_json jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(wounded_returned_json)='object'),
  dead_json jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(dead_json)='object'),
  wound_returned_at timestamptz,
  CHECK ((exited_segment IS NULL)=(exit_reason IS NULL)),
  CHECK ((participant_type='player' AND player_id IS NOT NULL AND city_id IS NOT NULL AND formation_id IS NOT NULL
            AND (exited_segment IS NULL)=(wound_returned_at IS NULL))
    OR (participant_type='npc' AND player_id IS NULL AND city_id IS NULL AND formation_id IS NULL
            AND wound_returned_at IS NULL AND side='defender')),
  UNIQUE (battle_id,formation_id),
  FOREIGN KEY (world_id,battle_id) REFERENCES battles (world_id,battle_id),
  FOREIGN KEY (world_id,player_id,city_id,formation_id) REFERENCES teams (world_id,player_id,city_id,team_id)
);
CREATE UNIQUE INDEX active_battle_formation ON battle_participants (formation_id)
  WHERE formation_id IS NOT NULL AND exited_segment IS NULL;
CREATE INDEX player_battles ON battle_participants (world_id,player_id,battle_id) WHERE exited_segment IS NULL;
CREATE TRIGGER preserve_battle_exit BEFORE UPDATE OR DELETE ON battle_participants
  FOR EACH ROW WHEN (OLD.exited_segment IS NOT NULL) EXECUTE FUNCTION reject_history_change();

CREATE TABLE battle_reports (
  report_id uuid_v7 PRIMARY KEY,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  world_id uuid_v7 NOT NULL,
  battle_id uuid_v7 NOT NULL UNIQUE,
  target_id uuid_v7 NOT NULL,
  created_at timestamptz NOT NULL,
  config_version text NOT NULL,
  summary_json jsonb NOT NULL CHECK (summary_json ?& ARRAY['attacker','defender']),
  payload_json jsonb NOT NULL CHECK (payload_json ?& ARRAY['battleId','targetId','configVersion','winner',
      'attackers','defenders','replayEvents','fortificationSummary']
    AND payload_json->>'battleId'=battle_id::text AND payload_json->>'targetId'=target_id::text
    AND payload_json->>'configVersion'=config_version AND jsonb_typeof(payload_json->'replayEvents')='array'
    AND payload_json->'fortificationSummary'='null'::jsonb),
  UNIQUE (world_id,report_id),
  FOREIGN KEY (world_id,battle_id,target_id) REFERENCES battles (world_id,battle_id,target_id)
);
CREATE TRIGGER immutable_battle_reports BEFORE UPDATE OR DELETE OR TRUNCATE ON battle_reports
  FOR EACH STATEMENT EXECUTE FUNCTION reject_history_change();

CREATE TABLE battle_report_deliveries (
  delivery_id uuid_v7 PRIMARY KEY,
  origin_world_id uuid_v7 NOT NULL REFERENCES worlds,
  world_id uuid_v7 NOT NULL,
  player_id uuid_v7 NOT NULL,
  report_id uuid_v7 NOT NULL,
  perspective text NOT NULL CHECK (perspective IN ('attacker','defender')),
  is_read boolean NOT NULL DEFAULT false,
  read_at timestamptz,
  read_event_id uuid_v7,
  created_at timestamptz NOT NULL,
  CHECK (is_read=(read_at IS NOT NULL) AND is_read=(read_event_id IS NOT NULL)),
  UNIQUE (player_id,report_id),
  FOREIGN KEY (world_id,report_id) REFERENCES battle_reports (world_id,report_id),
  FOREIGN KEY (world_id,player_id) REFERENCES players (world_id,player_id),
  FOREIGN KEY (world_id,player_id,read_event_id) REFERENCES domain_events (world_id,player_id,event_id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX report_inbox ON battle_report_deliveries (world_id,player_id,created_at DESC,report_id DESC);
CREATE INDEX unread_reports ON battle_report_deliveries (world_id,player_id) WHERE NOT is_read;
