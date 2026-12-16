-- cost_snapshot already has immutable terms, including the slot and paid amounts.
ALTER TABLE city_jobs ADD COLUMN cancelled_at timestamptz,
  ADD CONSTRAINT valid_cancellation CHECK (cancelled_at IS NULL OR
    (kind = 'construction' AND completed_at IS NULL AND cancelled_at >= started_at AND cancelled_at < ends_at));

CREATE UNIQUE INDEX one_active_build_per_site ON city_jobs (world_id, city_id, (cost_snapshot->>'slotId'))
  WHERE kind = 'construction' AND completed_at IS NULL AND cancelled_at IS NULL;
CREATE UNIQUE INDEX one_active_build_per_facility ON city_jobs (world_id, city_id, facility_id)
  WHERE kind = 'construction' AND completed_at IS NULL AND cancelled_at IS NULL;
CREATE INDEX building_deadlines ON city_jobs (world_id, player_id, ends_at, job_id)
  WHERE kind = 'construction' AND completed_at IS NULL AND cancelled_at IS NULL;

CREATE TRIGGER closed_building_job BEFORE UPDATE OR DELETE ON city_jobs
  FOR EACH ROW WHEN (OLD.kind = 'construction' AND (OLD.completed_at IS NOT NULL OR OLD.cancelled_at IS NOT NULL))
  EXECUTE FUNCTION reject_history_change();
