-- Employee clock-in location check (founder §6.3). Off until the agency turns it on.
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS location_check boolean NOT NULL DEFAULT false;
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS location_radius_meters integer NOT NULL DEFAULT 200;
ALTER TABLE agencies DROP CONSTRAINT IF EXISTS agencies_location_radius_check;
ALTER TABLE agencies
  ADD CONSTRAINT agencies_location_radius_check
  CHECK (location_radius_meters BETWEEN 50 AND 2000);

-- Where the address is on the map, set by the office. Without it nothing is compared.
ALTER TABLE client_locations ADD COLUMN IF NOT EXISTS latitude double precision;
ALTER TABLE client_locations ADD COLUMN IF NOT EXISTS longitude double precision;
ALTER TABLE client_locations DROP CONSTRAINT IF EXISTS client_locations_position_check;
ALTER TABLE client_locations
  ADD CONSTRAINT client_locations_position_check
  CHECK (
    (latitude IS NULL AND longitude IS NULL)
    OR (latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180)
  );

-- Where the phone said it was at the press, only for employees and only when the check is on.
ALTER TABLE clock_events ADD COLUMN IF NOT EXISTS latitude double precision;
ALTER TABLE clock_events ADD COLUMN IF NOT EXISTS longitude double precision;
ALTER TABLE clock_events ADD COLUMN IF NOT EXISTS accuracy_meters integer;
ALTER TABLE clock_events ADD COLUMN IF NOT EXISTS distance_meters integer;
ALTER TABLE clock_events ADD COLUMN IF NOT EXISTS location_status varchar(10);
ALTER TABLE clock_events DROP CONSTRAINT IF EXISTS clock_events_location_status_check;
ALTER TABLE clock_events
  ADD CONSTRAINT clock_events_location_status_check
  CHECK (location_status IS NULL OR location_status IN ('inside', 'outside', 'missing', 'unpinned'));
