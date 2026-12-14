-- Health information on the client file, shown to the assigned caregiver on the visit.
ALTER TABLE clients ADD COLUMN allergies text;
ALTER TABLE clients ADD COLUMN medical_notes text;
ALTER TABLE clients ADD COLUMN care_plan text;
