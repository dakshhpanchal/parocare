-- An agreement may round each visit up, to the nearest step or down. Existing ones rounded up.
ALTER TABLE billing_agreements
  ADD COLUMN IF NOT EXISTS rounding_method varchar(10) NOT NULL DEFAULT 'up';
ALTER TABLE billing_agreements DROP CONSTRAINT IF EXISTS billing_agreements_rounding_method_check;
ALTER TABLE billing_agreements
  ADD CONSTRAINT billing_agreements_rounding_method_check
  CHECK (rounding_method IN ('up', 'nearest', 'down'));
