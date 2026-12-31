-- A reviewed, missed open visit has no caregiver booking. Keep its original
-- interval separately so a clock change cannot give it a negative duration.
-- No visit, clock event, review or existing booking is changed on upgrade.
CREATE TABLE missed_open_visit_intervals (
  tenant_id uuid NOT NULL,
  visit_id uuid PRIMARY KEY,
  slot tstzrange NOT NULL CHECK (NOT isempty(slot)),
  FOREIGN KEY (tenant_id, visit_id) REFERENCES visits (tenant_id, id)
);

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
  -- Publication does not determine whether a past visit was worked.
  -- Use the latest decision only, and never set aside clock evidence.
  SELECT coalesce(array_agg(v.id), ARRAY[]::uuid[]) INTO preserved
  FROM visits v
  LEFT JOIN visit_booking_intervals b ON b.tenant_id = v.tenant_id AND b.visit_id = v.id
  LEFT JOIN missed_open_visit_intervals m ON m.tenant_id = v.tenant_id AND m.visit_id = v.id
  WHERE v.tenant_id = NEW.id AND v.deleted_at IS NULL AND (
    v.status = 'completed' OR (
      v.status = 'scheduled'
      AND v.date < (NEW.updated_at AT TIME ZONE OLD.timezone)::date
      AND upper(coalesce(b.slot, m.slot,
        visit_interval(OLD.timezone, v.date, v.start_minute, v.end_minute))) <= NEW.updated_at
      AND NOT EXISTS (SELECT 1 FROM clock_events e WHERE e.tenant_id = v.tenant_id AND e.visit_id = v.id)
      AND (SELECT r.action = 'notWorked' AND btrim(r.reason) <> '' FROM visit_reviews r
           WHERE r.tenant_id = v.tenant_id AND r.visit_id = v.id AND r.deleted_at IS NULL
           ORDER BY r.created_at DESC, r.seq DESC LIMIT 1)
    )
  );

  -- A subsequent change must keep the first snapshot. An assigned visit
  -- already has its own protected slot in visit_booking_intervals.
  INSERT INTO missed_open_visit_intervals (tenant_id, visit_id, slot)
  SELECT v.tenant_id, v.id, visit_interval(OLD.timezone, v.date, v.start_minute, v.end_minute)
  FROM visits v WHERE v.tenant_id = NEW.id AND v.id = ANY(preserved)
    AND v.status = 'scheduled' AND v.caregiver_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM missed_open_visit_intervals m
                    WHERE m.tenant_id = v.tenant_id AND m.visit_id = v.id);

  WITH proposed AS MATERIALIZED (
    SELECT v.id, v.caregiver_id, v.date, v.start_minute, v.status,
      coalesce(b.slot, visit_interval(OLD.timezone, v.date, v.start_minute, v.end_minute)) AS prior,
      CASE WHEN v.id = ANY(preserved) THEN b.slot
        ELSE visit_interval(NEW.timezone, v.date, v.start_minute, v.end_minute) END AS slot
    FROM visits v LEFT JOIN visit_booking_intervals b ON b.tenant_id = NEW.id AND b.visit_id = v.id
    WHERE v.tenant_id = NEW.id AND v.deleted_at IS NULL AND v.status <> 'cancelled'
      AND (v.caregiver_id IS NOT NULL OR NOT (v.id = ANY(preserved)))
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
        AND v.status = 'scheduled'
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
