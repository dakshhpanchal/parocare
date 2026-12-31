-- What kind of event it was, when it happened, and when the office found out (review 10.1).
ALTER TABLE incidents ADD COLUMN IF NOT EXISTS kind varchar(20) NOT NULL DEFAULT 'incident';
ALTER TABLE incidents ADD COLUMN IF NOT EXISTS occurred_at timestamptz;
ALTER TABLE incidents ADD COLUMN IF NOT EXISTS office_knew_at timestamptz;
ALTER TABLE incidents DROP CONSTRAINT IF EXISTS incidents_kind_check;
ALTER TABLE incidents ADD CONSTRAINT incidents_kind_check
  CHECK (kind IN ('incident', 'complaint', 'medication', 'error', 'other'));
