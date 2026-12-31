-- The old exclusion compared entered clock labels. Keep those labels and all visit history
-- intact. Only the exclusion index needs an interval on the agency's actual timeline.
-- As in shared/time/zoned.ts, try both adjacent offsets, using the earlier instant for a
-- repeat and the pre-transition offset when the label is skipped.
CREATE FUNCTION visit_instant(zone_name text, wall timestamp) RETURNS timestamptz
LANGUAGE sql STABLE STRICT AS $$
  WITH candidates AS (
    SELECT ((wall - interval '1 day') AT TIME ZONE zone_name) + interval '24 hours' AS prior,
           ((wall + interval '1 day') AT TIME ZONE zone_name) - interval '24 hours' AS following
  )
  SELECT CASE
    WHEN prior AT TIME ZONE zone_name = wall THEN prior
    WHEN following AT TIME ZONE zone_name = wall THEN following
    ELSE prior
  END FROM candidates
$$;

CREATE FUNCTION visit_interval(zone_name text, day date, starts integer, ends integer)
RETURNS tstzrange LANGUAGE sql STABLE STRICT AS $$
  WITH bounds AS (
    SELECT visit_instant(zone_name, day + make_interval(mins => starts)) AS lo,
           visit_instant(zone_name, day + make_interval(mins => ends)) AS hi
  )
  SELECT tstzrange(lo, greatest(lo, hi), '[)') FROM bounds
$$;

-- Derived index entries only. An old pair may already overlap after resolution. Allow
-- existing pairs to coexist, but check every new or changed booking against both of them.
-- A new booking's UUID text cannot equal the shared 'existing' key.
LOCK TABLE agencies IN SHARE MODE;
LOCK TABLE visits IN ACCESS EXCLUSIVE MODE;
CREATE TABLE visit_booking_intervals (
  tenant_id uuid NOT NULL,
  visit_id uuid PRIMARY KEY,
  caregiver_id uuid NOT NULL,
  slot tstzrange NOT NULL,
  booking_key text NOT NULL,
  FOREIGN KEY (tenant_id, visit_id) REFERENCES visits (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, caregiver_id) REFERENCES caregivers (tenant_id, id),
  CONSTRAINT visits_no_double_booking_instant EXCLUDE USING gist (
    caregiver_id WITH =, slot WITH &&, booking_key WITH <>
  )
);

INSERT INTO visit_booking_intervals
SELECT v.tenant_id, v.id, v.caregiver_id,
       visit_interval(a.timezone, v.date, v.start_minute, v.end_minute), 'existing'
FROM visits v JOIN agencies a ON a.id = v.tenant_id
WHERE v.caregiver_id IS NOT NULL AND v.status <> 'cancelled' AND v.deleted_at IS NULL;

CREATE FUNCTION maintain_visit_interval() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  agency_zone text;
  booked tstzrange;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (OLD.tenant_id, OLD.caregiver_id, OLD.date, OLD.start_minute, OLD.end_minute,
        OLD.status = 'cancelled', OLD.deleted_at IS NULL)
       IS NOT DISTINCT FROM
       (NEW.tenant_id, NEW.caregiver_id, NEW.date, NEW.start_minute, NEW.end_minute,
        NEW.status = 'cancelled', NEW.deleted_at IS NULL) THEN
      RETURN NEW;
    END IF;
  END IF;
  -- A timezone refresh and a booking must not miss each other's uncommitted rows.
  -- Never queue a booking behind a settings change after its final end-time check.
  IF NOT pg_try_advisory_xact_lock_shared(23, hashtext(NEW.tenant_id::text)) THEN
    RAISE EXCEPTION 'Agency timezone is changing' USING ERRCODE = '55P03';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    DELETE FROM visit_booking_intervals WHERE visit_id = OLD.id AND tenant_id = OLD.tenant_id;
  END IF;
  IF NEW.caregiver_id IS NOT NULL AND NEW.status <> 'cancelled' AND NEW.deleted_at IS NULL THEN
    SELECT timezone INTO STRICT agency_zone FROM agencies WHERE id = NEW.tenant_id;
    booked := visit_interval(agency_zone, NEW.date, NEW.start_minute, NEW.end_minute);
    IF isempty(booked) THEN
      RAISE EXCEPTION 'Visit must end after its start in agency time' USING ERRCODE = '23514';
    END IF;
    INSERT INTO visit_booking_intervals VALUES
      (NEW.tenant_id, NEW.id, NEW.caregiver_id, booked, NEW.id::text);
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER maintain_visit_interval AFTER INSERT OR UPDATE ON visits
  FOR EACH ROW EXECUTE FUNCTION maintain_visit_interval();

-- A settings change reinterprets the same entered times. Preserve any newly exposed
-- historical clashes for Scheduling to flag, just as on upgrade.
CREATE FUNCTION refresh_visit_intervals() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT pg_try_advisory_xact_lock(23, hashtext(NEW.id::text)) THEN
    RAISE EXCEPTION 'Agency bookings are changing' USING ERRCODE = '55P03';
  END IF;
  UPDATE visit_booking_intervals SET booking_key = 'existing' WHERE tenant_id = NEW.id;
  UPDATE visit_booking_intervals b
    SET slot = visit_interval(NEW.timezone, v.date, v.start_minute, v.end_minute)
    FROM visits v WHERE b.tenant_id = NEW.id AND v.tenant_id = NEW.id AND v.id = b.visit_id;
  RETURN NEW;
END
$$;
CREATE TRIGGER refresh_visit_intervals AFTER UPDATE OF timezone ON agencies
  FOR EACH ROW WHEN (OLD.timezone IS DISTINCT FROM NEW.timezone)
  EXECUTE FUNCTION refresh_visit_intervals();

ALTER TABLE visits DROP CONSTRAINT visits_no_double_booking;
