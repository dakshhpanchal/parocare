-- Keep aligned with the scheduling and coverage table definitions.
-- Only adds columns and a table, and narrows one index, so the version before this one still
-- runs on the result. No visit, offer or call-off is removed, and no status changes.

-- Recurring visits ----------------------------------------------------------------------------

-- "This and future" ends a series and starts another. The later parts name the first one, so
-- that the whole of it can still be found. Null on the first part and on a series never split.
ALTER TABLE visit_series ADD COLUMN root_id uuid;
ALTER TABLE visit_series ADD CONSTRAINT visit_series_root_fk
  FOREIGN KEY (tenant_id, root_id) REFERENCES visit_series (tenant_id, id);
ALTER TABLE visit_series ADD CONSTRAINT visit_series_root_other CHECK (root_id <> id);
CREATE INDEX visit_series_root_idx ON visit_series (tenant_id, root_id) WHERE root_id IS NOT NULL;

-- Splits made before this were not linked, but one request ended the earlier part and created
-- the later one, and the audit log kept both. Only an unmistakable pair is linked: anything else
-- stays separate rather than being guessed (see STEP_6_7.md for how to list those).
WITH RECURSIVE requests AS (
  SELECT tenant_id,
    array_agg(DISTINCT entity_id) FILTER (WHERE action = 'scheduling.series.ended') AS ended,
    array_agg(DISTINCT entity_id) FILTER (WHERE action = 'scheduling.series.created') AS created,
    max(occurred_at) - min(occurred_at) AS took
  FROM audit_log
  WHERE action IN ('scheduling.series.ended', 'scheduling.series.created')
  GROUP BY tenant_id, request_id, actor_id
), splits AS (
  SELECT later.id, earlier.id AS earlier_id, later.tenant_id
  FROM requests
  JOIN visit_series earlier ON earlier.tenant_id = requests.tenant_id
    AND earlier.id = requests.ended[1]
  JOIN visit_series later ON later.tenant_id = requests.tenant_id
    AND later.id = requests.created[1]
  WHERE cardinality(requests.ended) = 1 AND cardinality(requests.created) = 1
    AND requests.took < interval '1 minute'
    AND later.client_id = earlier.client_id
    AND later.weekdays = earlier.weekdays
    AND later.starts_on > earlier.starts_on
    AND earlier.ends_on < later.starts_on
), parts AS (
  SELECT id, earlier_id AS root_id, tenant_id FROM splits
  WHERE NOT EXISTS (SELECT 1 FROM splits AS before WHERE before.id = splits.earlier_id)
  UNION ALL
  SELECT splits.id, parts.root_id, splits.tenant_id
  FROM splits JOIN parts ON parts.id = splits.earlier_id
)
UPDATE visit_series AS series SET root_id = parts.root_id
FROM parts
WHERE series.id = parts.id AND series.tenant_id = parts.tenant_id;

-- Why a published visit was changed -----------------------------------------------------------

-- The audit log names only the fields, because it must not hold personal details. This keeps
-- the reason, and what each changed field was and became.
CREATE TABLE visit_change_history (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES agencies (id),
  visit_id uuid NOT NULL,
  reason varchar(500) NOT NULL,
  before jsonb NOT NULL,
  after jsonb NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  deleted_at timestamptz,
  deleted_by uuid,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, visit_id) REFERENCES visits (tenant_id, id),
  CONSTRAINT visit_change_history_reason_present CHECK (btrim(reason) <> '')
);
CREATE INDEX visit_change_history_lookup_idx ON visit_change_history (tenant_id, visit_id, seq);
CREATE TRIGGER visit_change_history_no_update_or_delete
  BEFORE UPDATE OR DELETE ON visit_change_history
  FOR EACH ROW EXECUTE FUNCTION history_reject_change();
CREATE TRIGGER visit_change_history_no_truncate
  BEFORE TRUNCATE ON visit_change_history
  FOR EACH STATEMENT EXECUTE FUNCTION history_reject_change();

-- Who is responsible for finding cover. Empty once the visit is covered or cancelled.
ALTER TABLE visits ADD COLUMN cover_owner_id uuid;

-- Offers --------------------------------------------------------------------------------------

-- A confirmed offer that no longer holds: the contractor called off or was taken off. It stays
-- 'confirmed', which is what happened, and stops counting towards one confirmed offer a visit.
ALTER TABLE visit_offers ADD COLUMN ended_at timestamptz;
ALTER TABLE visit_offers ADD CONSTRAINT visit_offers_ended
  CHECK (ended_at IS NULL OR status = 'confirmed');
-- When these ended was never recorded, so the text says so and the time is the upgrade's.
UPDATE visit_offers AS offer
SET ended_at = now(), closed_reason = 'Ended before this was recorded'
FROM visits AS visit
WHERE visit.tenant_id = offer.tenant_id AND visit.id = offer.visit_id
  AND offer.status = 'confirmed' AND offer.deleted_at IS NULL
  AND visit.caregiver_id IS DISTINCT FROM offer.caregiver_id;
DROP INDEX visit_offers_confirmed_uidx;
CREATE UNIQUE INDEX visit_offers_confirmed_uidx ON visit_offers (visit_id)
  WHERE status = 'confirmed' AND ended_at IS NULL AND deleted_at IS NULL;

-- Call-offs -----------------------------------------------------------------------------------

-- When the caregiver got in touch. Null on older rows: only when they were entered is known.
ALTER TABLE call_offs ADD COLUMN received_at timestamptz;
-- The date the visit had. The caregiver is kept off it only while it is still on that date.
ALTER TABLE call_offs ADD COLUMN visit_date date;
-- A call-off recorded by mistake stays, with why it was one.
ALTER TABLE call_offs ADD COLUMN corrected_at timestamptz;
ALTER TABLE call_offs ADD COLUMN corrected_by uuid;
ALTER TABLE call_offs ADD COLUMN correction_reason varchar(500);
ALTER TABLE call_offs ADD CONSTRAINT call_offs_corrected CHECK (
  (corrected_at IS NULL) = (corrected_by IS NULL)
  AND (corrected_at IS NULL) = (correction_reason IS NULL)
);
CREATE INDEX call_offs_date_idx ON call_offs (tenant_id, visit_date);

-- A visit moved to another day from Coverage says which day it had, and the audit log when it
-- moved. For any other the visit's date is taken, so nobody called off is let back in silently.
UPDATE call_offs AS call_off SET visit_date = CASE
    WHEN call_off.created_at < moved.at
      THEN substring(visit.move_note FROM '^Moved from (\d{4}-\d{2}-\d{2}) ')::date
    ELSE visit.date
  END
FROM visits AS visit
LEFT JOIN LATERAL (
  SELECT max(occurred_at) AS at FROM audit_log
  WHERE tenant_id = visit.tenant_id AND entity_type = 'Visit' AND entity_id = visit.id
    AND action = 'scheduling.visit.updated' AND details -> 'changed' ? 'moveNote'
) AS moved ON true
WHERE visit.tenant_id = call_off.tenant_id AND visit.id = call_off.visit_id;
