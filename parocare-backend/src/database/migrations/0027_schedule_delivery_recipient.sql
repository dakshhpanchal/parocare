-- Bind a schedule change to its original caregiver, even after account replacement.
-- A legacy delivery has no provable profile. The sender routes it to the office.
ALTER TABLE email_deliveries
  ADD COLUMN schedule_caregiver_id uuid,
  ADD COLUMN schedule_warning_sent boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT schedule_delivery_caregiver_fk
    FOREIGN KEY (tenant_id, schedule_caregiver_id) REFERENCES caregivers (tenant_id, id);
