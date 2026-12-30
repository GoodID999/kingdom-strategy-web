-- The existing building_deadlines index excludes training and treatment.
-- Scan only unfinished work, including waiting batches with immutable JSON terms.
CREATE INDEX IF NOT EXISTS city_jobs_recovery ON city_jobs (world_id, ends_at, job_id)
  INCLUDE (player_id, kind) WHERE completed_at IS NULL AND cancelled_at IS NULL;

-- A player can have many completed marches per field. Recovery needs the world
-- and target together when checking whether a field has a travel history.
CREATE INDEX IF NOT EXISTS marches_by_target ON marches (world_id, expected_target_id);
