-- Keeps travel with pay periods an older version of the API submitted or approved, without ever
-- presenting a guess as history. The work is in functions, because it has to run again whenever an
-- older version was used for a while: see `upgradeDatabase` in src/database/migrate.ts, which
-- calls settle_timesheet_travel() before every start of the API.

-- Invoices bill the drive above normal travel, so what was normal is kept with the drives.
ALTER TABLE timesheet_periods ADD COLUMN IF NOT EXISTS normal_travel_minutes integer;

-- Whether an approved period's stored travel may be billed:
--   matched   it is what was paid
--   review    it is not, or cannot be known: a person has to enter it
--   verified  a person entered it
-- Null on an approved period means an older version approved it and nobody has compared it yet.
ALTER TABLE timesheet_periods ADD COLUMN IF NOT EXISTS travel_check varchar(20);
ALTER TABLE timesheet_periods DROP CONSTRAINT IF EXISTS timesheet_periods_travel_check_known;
ALTER TABLE timesheet_periods ADD CONSTRAINT timesheet_periods_travel_check_known
  CHECK (travel_check IN ('matched', 'review', 'verified'));
ALTER TABLE timesheet_periods DROP CONSTRAINT IF EXISTS timesheet_periods_normal_travel;
ALTER TABLE timesheet_periods ADD CONSTRAINT timesheet_periods_normal_travel
  CHECK (normal_travel_minutes BETWEEN 0 AND 120);

-- The drive into each worked visit of a period, from the areas and drive times of now. The first
-- visit of a day has no drive; null minutes are a drive nobody can estimate. Follows `outcomeOf`
-- in verification and `incomingTravel` in shared/eligibility, for visits already decided.
CREATE OR REPLACE FUNCTION timesheet_drives(period_id uuid)
RETURNS TABLE (visit_id uuid, caregiver_id uuid, engagement varchar, minutes integer)
LANGUAGE sql STABLE AS $$
  WITH worked AS (
    SELECT visit.tenant_id, visit.id, visit.caregiver_id, visit.assigned_as, visit.date,
      visit.start_minute, area.id AS area_id
    FROM timesheet_periods period
    JOIN visits visit ON visit.tenant_id = period.tenant_id
      AND visit.date BETWEEN period.starts_on AND period.ends_on
      AND visit.deleted_at IS NULL
      AND visit.status <> 'cancelled'
      AND visit.caregiver_id IS NOT NULL
    LEFT JOIN LATERAL (
      SELECT action, actual_start, actual_end FROM visit_reviews
      WHERE tenant_id = visit.tenant_id AND visit_id = visit.id
      ORDER BY created_at DESC, seq DESC
      LIMIT 1
    ) review ON true
    LEFT JOIN clock_events clock_in ON clock_in.tenant_id = visit.tenant_id
      AND clock_in.visit_id = visit.id AND clock_in.type = 'in'
    LEFT JOIN clock_events clock_out ON clock_out.tenant_id = visit.tenant_id
      AND clock_out.visit_id = visit.id AND clock_out.type = 'out'
    LEFT JOIN client_locations place ON place.tenant_id = visit.tenant_id
      AND place.id = visit.location_id AND place.deleted_at IS NULL
    LEFT JOIN service_areas area ON area.tenant_id = visit.tenant_id
      AND area.id = place.area_id AND area.deleted_at IS NULL
    WHERE period.id = $1
      -- Worked means at least one minute, rounded.
      AND CASE coalesce(review.action, 'none')
        WHEN 'notWorked' THEN interval '0'
        WHEN 'corrected' THEN review.actual_end - review.actual_start
        ELSE clock_out.occurred_at - clock_in.occurred_at
      END >= interval '30 seconds'
  ), driven AS (
    SELECT *, lag(id) OVER day AS before_id, lag(area_id) OVER day AS before_area_id
    FROM worked
    WINDOW day AS (PARTITION BY caregiver_id, date ORDER BY start_minute, id)
  )
  SELECT driven.id, driven.caregiver_id, driven.assigned_as,
    CASE WHEN driven.area_id = driven.before_area_id THEN agency.normal_travel_minutes
      ELSE pair.minutes END
  FROM driven
  JOIN agencies agency ON agency.id = driven.tenant_id
  LEFT JOIN area_travel pair ON pair.tenant_id = driven.tenant_id
    AND pair.first_area_id = least(driven.area_id, driven.before_area_id)
    AND pair.second_area_id = greatest(driven.area_id, driven.before_area_id)
    AND pair.deleted_at IS NULL
  WHERE driven.before_id IS NOT NULL
$$;

-- What was paid for travel in an approved period beside what its drives add up to, for each
-- caregiver and engagement. Uses the stored drives, or those of now when none are stored.
CREATE OR REPLACE FUNCTION timesheet_travel_comparison(period_id uuid)
RETURNS TABLE (
  caregiver_id uuid, engagement varchar, paid_minutes integer, calculated_minutes integer
)
LANGUAGE sql STABLE AS $$
  WITH paid AS (
    SELECT line.caregiver_id, line.engagement, sum(line.travel_minutes) AS minutes
    FROM timesheet_lines line
    WHERE line.period_id = $1 AND line.deleted_at IS NULL
    GROUP BY 1, 2
  ), drives AS (
    SELECT visit.caregiver_id, visit.assigned_as, stored.value::integer AS minutes
    FROM timesheet_periods period
    CROSS JOIN LATERAL jsonb_each_text(period.travel_by_visit) stored
    JOIN visits visit ON visit.tenant_id = period.tenant_id AND visit.id = stored.key::uuid
    WHERE period.id = $1
    UNION ALL
    SELECT drive.caregiver_id, drive.engagement, drive.minutes
    FROM timesheet_periods period
    CROSS JOIN LATERAL timesheet_drives(period.id) drive
    WHERE period.id = $1 AND period.travel_by_visit IS NULL
  ), calculated AS (
    -- A visit booked as one kind of engagement is paid on the caregiver's other line when that is
    -- the only one they had.
    SELECT drives.caregiver_id,
      CASE
        WHEN EXISTS (SELECT 1 FROM paid WHERE paid.caregiver_id = drives.caregiver_id)
          AND NOT EXISTS (SELECT 1 FROM paid WHERE paid.caregiver_id = drives.caregiver_id
            AND paid.engagement = drives.assigned_as)
        THEN CASE drives.assigned_as WHEN 'employee' THEN 'contractor' ELSE 'employee' END
        ELSE drives.assigned_as
      END AS engagement,
      sum(drives.minutes) AS minutes
    FROM drives
    GROUP BY 1, 2
  )
  SELECT coalesce(paid.caregiver_id, calculated.caregiver_id),
    coalesce(paid.engagement, calculated.engagement)::varchar,
    coalesce(paid.minutes, 0)::integer, coalesce(calculated.minutes, 0)::integer
  FROM paid FULL JOIN calculated ON calculated.caregiver_id = paid.caregiver_id
    AND calculated.engagement = paid.engagement
$$;

-- Whether what counted as normal for an approved period is unknown: none was kept with it, it was
-- changed since the approval, and there is a drive it matters for. Older versions recorded that it
-- changed, but not from what.
CREATE OR REPLACE FUNCTION timesheet_normal_travel_unknown(period_id uuid)
RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM timesheet_periods period
    JOIN audit_log entry ON entry.tenant_id = period.tenant_id
      AND entry.entity_type = 'agency'
      AND entry.entity_id = period.tenant_id
      AND entry.action = 'agency.settings.updated'
      AND entry.occurred_at >= period.approved_at
      AND entry.details -> 'changed' @> '["normalTravelMinutes"]'::jsonb
    WHERE period.id = $1 AND period.normal_travel_minutes IS NULL
  ) AND EXISTS (SELECT 1 FROM timesheet_drives($1) drive WHERE drive.minutes IS NOT NULL)
$$;

-- Settles every period an older version left behind. Stored travel is never replaced, and paid
-- amounts are never touched. Safe to run at any time; a period is looked at once.
CREATE OR REPLACE FUNCTION settle_timesheet_travel()
RETURNS TABLE (
  -- Submitted periods that were given today's travel, which their pay followed until now.
  kept integer,
  matched integer,
  flagged integer,
  -- All approved periods waiting for a person, from this run and earlier ones.
  waiting integer
)
LANGUAGE plpgsql AS $$
BEGIN
  LOCK TABLE timesheet_periods IN SHARE ROW EXCLUSIVE MODE;

  UPDATE timesheet_periods period
  SET travel_by_visit = coalesce(
      period.travel_by_visit,
      (SELECT jsonb_object_agg(drive.visit_id, drive.minutes) FROM timesheet_drives(period.id) drive),
      '{}'::jsonb
    ),
    normal_travel_minutes = coalesce(period.normal_travel_minutes, agency.normal_travel_minutes)
  FROM agencies agency
  WHERE agency.id = period.tenant_id
    AND period.status = 'submitted'
    AND period.deleted_at IS NULL
    AND (period.travel_by_visit IS NULL OR period.normal_travel_minutes IS NULL);
  GET DIAGNOSTICS kept = ROW_COUNT;

  -- A mismatch keeps only the flag: no estimate is stored for it.
  UPDATE timesheet_periods period
  SET travel_check = 'review'
  WHERE period.status = 'approved'
    AND period.deleted_at IS NULL
    AND period.travel_check IS NULL
    AND (
      timesheet_normal_travel_unknown(period.id)
      OR EXISTS (
        SELECT 1 FROM timesheet_travel_comparison(period.id) compared
        WHERE compared.paid_minutes <> compared.calculated_minutes
      )
    );
  GET DIAGNOSTICS flagged = ROW_COUNT;

  UPDATE timesheet_periods period
  SET travel_check = 'matched',
    travel_by_visit = coalesce(
      period.travel_by_visit,
      (SELECT jsonb_object_agg(drive.visit_id, drive.minutes) FROM timesheet_drives(period.id) drive),
      '{}'::jsonb
    ),
    normal_travel_minutes = coalesce(period.normal_travel_minutes, agency.normal_travel_minutes)
  FROM agencies agency
  WHERE agency.id = period.tenant_id
    AND period.status = 'approved'
    AND period.deleted_at IS NULL
    AND period.travel_check IS NULL;
  GET DIAGNOSTICS matched = ROW_COUNT;

  SELECT count(*) INTO waiting FROM timesheet_periods period
  WHERE period.travel_check = 'review' AND period.deleted_at IS NULL;
  RETURN NEXT;
END;
$$;
