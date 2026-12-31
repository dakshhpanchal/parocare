-- 0023 indexes assignments only. Protect the duration of open visits as well,
-- without revalidating unchanged historical labels on unrelated writes.
CREATE FUNCTION check_open_visit_duration() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  zone_name text;
BEGIN
  IF TG_OP = 'UPDATE' AND (OLD.date, OLD.start_minute, OLD.end_minute)
      IS NOT DISTINCT FROM (NEW.date, NEW.start_minute, NEW.end_minute) THEN
    RETURN NEW;
  END IF;
  IF NOT pg_try_advisory_xact_lock_shared(23, hashtext(NEW.tenant_id::text)) THEN
    RAISE EXCEPTION 'Agency timezone is changing' USING ERRCODE = '55P03';
  END IF;
  SELECT timezone INTO STRICT zone_name FROM agencies WHERE id = NEW.tenant_id;
  IF isempty(visit_interval(zone_name, NEW.date, NEW.start_minute, NEW.end_minute)) THEN
    RAISE EXCEPTION 'Visit must end after its start in agency time' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER check_open_visit_duration BEFORE INSERT OR UPDATE OF date, start_minute, end_minute
  ON visits FOR EACH ROW WHEN (NEW.caregiver_id IS NULL AND NEW.status = 'scheduled' AND NEW.deleted_at IS NULL)
  EXECUTE FUNCTION check_open_visit_duration();

-- Retain 0024's pairwise conflict validation and transaction lock.
CREATE OR REPLACE FUNCTION refresh_visit_intervals() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  problem record;
  exceptions uuid[];
  preserved uuid[];
BEGIN
  IF NOT pg_try_advisory_xact_lock(23, hashtext(NEW.id::text)) THEN
    RAISE EXCEPTION 'Agency bookings are changing' USING ERRCODE = '55P03';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = NEW.timezone) THEN
    RAISE EXCEPTION 'Unsupported agency timezone' USING ERRCODE = 'PC001';
  END IF;

  -- NEW.updated_at is the settings change instant from the agency clock.
  -- Preserve the original booking, including its exclusion protection, when
  -- Verification already decided a past published visit did not take place.
  SELECT coalesce(array_agg(v.id), ARRAY[]::uuid[]) INTO preserved
  FROM visits v JOIN visit_booking_intervals b ON b.tenant_id = v.tenant_id AND b.visit_id = v.id
  WHERE v.tenant_id = NEW.id AND v.deleted_at IS NULL AND (
    v.status = 'completed' OR (
      v.status = 'scheduled' AND v.published_at IS NOT NULL
      AND v.date < (NEW.updated_at AT TIME ZONE OLD.timezone)::date
      AND upper(b.slot) <= NEW.updated_at
      AND NOT EXISTS (SELECT 1 FROM clock_events e WHERE e.tenant_id = v.tenant_id AND e.visit_id = v.id)
      AND (SELECT r.action FROM visit_reviews r
           WHERE r.tenant_id = v.tenant_id AND r.visit_id = v.id AND r.deleted_at IS NULL
           ORDER BY r.created_at DESC, r.seq DESC LIMIT 1) = 'notWorked'
    )
  );

  WITH proposed AS MATERIALIZED (
    SELECT v.id, v.caregiver_id, v.date, v.start_minute, v.status,
      coalesce(b.slot, visit_interval(OLD.timezone, v.date, v.start_minute, v.end_minute)) AS prior,
      CASE WHEN v.id = ANY(preserved) THEN b.slot
        ELSE visit_interval(NEW.timezone, v.date, v.start_minute, v.end_minute) END AS slot
    FROM visits v LEFT JOIN visit_booking_intervals b ON b.tenant_id = NEW.id AND b.visit_id = v.id
    WHERE v.tenant_id = NEW.id AND v.deleted_at IS NULL AND v.status <> 'cancelled'
  )
  SELECT a.id, a.date, a.start_minute, b.date AS other_date, b.start_minute AS other_start
  INTO problem FROM proposed a
  LEFT JOIN proposed b ON a.caregiver_id = b.caregiver_id AND a.id <> b.id
    AND a.slot && b.slot AND NOT (a.prior && b.prior)
  WHERE a.status <> 'completed' AND NOT (a.id = ANY(preserved)) AND
    ((isempty(a.slot) AND NOT isempty(a.prior)) OR b.id IS NOT NULL)
  ORDER BY a.date, a.start_minute LIMIT 1;

  IF FOUND THEN
    IF problem.date < (NEW.updated_at AT TIME ZONE OLD.timezone)::date AND EXISTS (
      SELECT 1 FROM visits v WHERE v.tenant_id = NEW.id AND v.id = problem.id
        AND v.status = 'scheduled' AND v.published_at IS NOT NULL AND v.caregiver_id IS NOT NULL
        AND visit_instant(OLD.timezone, v.date + make_interval(mins => v.end_minute)) <= NEW.updated_at
        AND NOT EXISTS (SELECT 1 FROM clock_events e WHERE e.tenant_id = NEW.id AND e.visit_id = v.id)
    ) THEN
      RAISE EXCEPTION 'Historical visit needs review' USING ERRCODE = 'PC003',
        DETAIL = format('%s at %s', to_char(problem.date, 'YYYY-MM-DD'),
          to_char(make_interval(mins => problem.start_minute), 'HH24:MI'));
    END IF;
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
      AND NOT (v.id = ANY(preserved));
  INSERT INTO visit_booking_intervals (tenant_id, visit_id, caregiver_id, slot, booking_key)
  SELECT v.tenant_id, v.id, v.caregiver_id,
    visit_interval(NEW.timezone, v.date, v.start_minute, v.end_minute),
    CASE WHEN v.id = ANY(exceptions) THEN 'existing' ELSE v.id::text END
  FROM visits v WHERE v.tenant_id = NEW.id AND v.caregiver_id IS NOT NULL
    AND v.status IN ('scheduled','in_progress') AND v.deleted_at IS NULL
    AND NOT (v.id = ANY(preserved));
  RETURN NEW;
END
$$;
