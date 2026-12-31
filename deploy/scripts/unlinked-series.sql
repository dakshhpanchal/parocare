-- Recurring visits that may be parts of one arrangement that was split before migration 0022, and
-- that the migration did not link because it was not sure. Reads only.
--
-- Each row pairs a part that ended with a later one for the same client and weekdays. The earlier
-- part can have ended long before the later one starts, when its last visits were cancelled
-- afterwards: gap_days counts the days between them. same_request is true when the audit log shows
-- that one request ended the one and created the other, which makes a split likely. Otherwise the
-- pair can just as well be two separate arrangements, so ask before linking any.
SELECT later.tenant_id,
  later.client_id,
  earlier.id AS earlier_part,
  earlier.starts_on AS earlier_starts_on,
  earlier.ends_on AS earlier_ends_on,
  later.id AS later_part,
  later.starts_on AS later_starts_on,
  later.ends_on AS later_ends_on,
  later.starts_on - earlier.ends_on - 1 AS gap_days,
  EXISTS (
    SELECT 1
    FROM audit_log AS ended
    JOIN audit_log AS created ON created.tenant_id = ended.tenant_id
      AND created.request_id = ended.request_id
      AND created.action = 'scheduling.series.created' AND created.entity_id = later.id
    WHERE ended.tenant_id = later.tenant_id
      AND ended.action = 'scheduling.series.ended' AND ended.entity_id = earlier.id
  ) AS same_request
FROM visit_series AS later
JOIN visit_series AS earlier ON earlier.tenant_id = later.tenant_id
  AND earlier.client_id = later.client_id
  AND earlier.weekdays = later.weekdays
  AND earlier.id <> later.id
  AND earlier.starts_on <= later.starts_on
  AND earlier.ends_on < later.starts_on
-- Splits made since are linked as they are made.
JOIN schema_migrations AS migration ON migration.id = '0022_scheduling_coverage.sql'
  AND earlier.created_at < migration.applied_at
  AND later.created_at < migration.applied_at
WHERE later.root_id IS NULL
  AND earlier.root_id IS DISTINCT FROM later.id
  AND later.deleted_at IS NULL AND earlier.deleted_at IS NULL
ORDER BY same_request DESC, later.tenant_id, later.client_id, later.starts_on, gap_days;
