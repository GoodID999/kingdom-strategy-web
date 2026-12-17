ALTER TABLE cities
  ADD COLUMN last_manpower_reset_at timestamptz,
  ADD COLUMN weekly_manpower_purchased integer NOT NULL DEFAULT 0 CHECK (weekly_manpower_purchased >= 0);

-- Waiting jobs keep immutable estimates in cost_snapshot until their predecessor finishes.
CREATE UNIQUE INDEX training_in_progress ON city_jobs (world_id,city_id,facility_id)
  WHERE kind='training' AND started_at IS NOT NULL AND completed_at IS NULL;
CREATE INDEX pending_training ON city_jobs (world_id,player_id,city_id,facility_id,queued_at)
  WHERE kind='training' AND completed_at IS NULL;
CREATE TRIGGER closed_training_job BEFORE UPDATE OR DELETE ON city_jobs
  FOR EACH ROW WHEN (OLD.kind='training' AND OLD.completed_at IS NOT NULL)
  EXECUTE FUNCTION reject_history_change();
