-- Postal prefixes (first three characters, like V6K) that place an address in an area.
ALTER TABLE service_areas ADD COLUMN postal_prefixes text[] NOT NULL DEFAULT '{}';
