-- Keep the original booking guard and migration-time exceptions. An agency settings
-- edit must never create a new exception, including between two pre-upgrade visits.
CREATE OR REPLACE FUNCTION refresh_visit_intervals() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  problem record;
  exceptions uuid[];
BEGIN
  IF NOT pg_try_advisory_xact_lock(23, hashtext(NEW.id::text)) THEN
    RAISE EXCEPTION 'Agency bookings are changing' USING ERRCODE = '55P03';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = NEW.timezone) THEN
    RAISE EXCEPTION 'Unsupported agency timezone' USING ERRCODE = 'PC001';
  END IF;

  -- Completed work keeps its recorded interval. Include unassigned visits in the
  -- duration check. Compare individual pairs, since an old clash is not permission
  -- for a different clash involving either of the same caregivers or visits.
  WITH proposed AS MATERIALIZED (
    SELECT v.id, v.caregiver_id, v.date, v.start_minute, v.status,
      coalesce(b.slot, visit_interval(OLD.timezone, v.date, v.start_minute, v.end_minute)) AS prior,
      CASE WHEN v.status = 'completed' THEN b.slot
        ELSE visit_interval(NEW.timezone, v.date, v.start_minute, v.end_minute) END AS slot
    FROM visits v LEFT JOIN visit_booking_intervals b ON b.tenant_id = NEW.id AND b.visit_id = v.id
    WHERE v.tenant_id = NEW.id AND v.deleted_at IS NULL AND v.status <> 'cancelled'
  )
  SELECT a.date, a.start_minute, b.date AS other_date, b.start_minute AS other_start
  INTO problem FROM proposed a
  LEFT JOIN proposed b ON a.caregiver_id = b.caregiver_id AND a.id <> b.id
    AND a.slot && b.slot AND NOT (a.prior && b.prior)
  WHERE a.status <> 'completed' AND
    ((isempty(a.slot) AND NOT isempty(a.prior)) OR b.id IS NOT NULL)
  ORDER BY a.date, a.start_minute LIMIT 1;

  IF FOUND THEN
    RAISE EXCEPTION 'Timezone would invalidate schedule' USING ERRCODE = 'PC002',
      DETAIL = format('%s at %s %s', to_char(problem.date, 'YYYY-MM-DD'),
        to_char(make_interval(mins => problem.start_minute), 'HH24:MI'),
        CASE WHEN problem.other_date IS NULL THEN 'would have no positive duration'
        ELSE format('would overlap %s at %s', to_char(problem.other_date, 'YYYY-MM-DD'),
          to_char(make_interval(mins => problem.other_start), 'HH24:MI')) END);
  END IF;

  -- Remove the old positions together before reinserting. Updating one at a time
  -- could collide with the previous position of a neighbour that also moves.
  SELECT array_agg(b.visit_id) INTO exceptions FROM visit_booking_intervals b
    WHERE b.tenant_id = NEW.id AND b.booking_key = 'existing' AND EXISTS (
      SELECT 1 FROM visit_booking_intervals other WHERE other.tenant_id = b.tenant_id
        AND other.caregiver_id = b.caregiver_id AND other.visit_id <> b.visit_id
        AND other.slot && b.slot
    );
  DELETE FROM visit_booking_intervals b USING visits v
    WHERE b.tenant_id = NEW.id AND v.tenant_id = NEW.id AND v.id = b.visit_id
      AND v.status <> 'completed';
  INSERT INTO visit_booking_intervals (tenant_id, visit_id, caregiver_id, slot, booking_key)
  SELECT v.tenant_id, v.id, v.caregiver_id,
    visit_interval(NEW.timezone, v.date, v.start_minute, v.end_minute),
    CASE WHEN v.id = ANY(exceptions) THEN 'existing' ELSE v.id::text END
  FROM visits v WHERE v.tenant_id = NEW.id AND v.caregiver_id IS NOT NULL
    AND v.status IN ('scheduled','in_progress') AND v.deleted_at IS NULL;
  RETURN NEW;
END
$$;
