-- The province an agency works in, chosen when it is created. Existing agencies are in BC.
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS province varchar(2) NOT NULL DEFAULT 'BC';
ALTER TABLE agencies DROP CONSTRAINT IF EXISTS agencies_province_check;
ALTER TABLE agencies
  ADD CONSTRAINT agencies_province_check
  CHECK (province IN ('AB', 'BC', 'MB', 'NB', 'NL', 'NS', 'NT', 'NU', 'ON', 'PE', 'QC', 'SK', 'YT'));
