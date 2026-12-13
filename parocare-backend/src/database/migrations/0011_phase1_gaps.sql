-- Caregiver records: where a caregiver works, what they prefer, and a fuller lifecycle.
ALTER TABLE caregivers ADD COLUMN service_areas text[] NOT NULL DEFAULT '{}';
ALTER TABLE caregivers ADD COLUMN work_preferences text;
ALTER TABLE caregivers DROP CONSTRAINT caregivers_status_known;
ALTER TABLE caregivers ADD CONSTRAINT caregivers_status_known
  CHECK (status IN ('onboarding', 'active', 'on_leave', 'inactive'));

-- Client care requirements: how often service is needed, and what the client prefers.
ALTER TABLE client_requirements ADD COLUMN service_frequency varchar(200);
ALTER TABLE client_requirements ADD COLUMN preferences text;

-- Demo and contact requests from the public website. Not tenant data.
CREATE TABLE demo_requests (
  id uuid PRIMARY KEY,
  name varchar(200) NOT NULL,
  email varchar(320) NOT NULL,
  organization varchar(200) NOT NULL,
  phone varchar(40),
  caregiver_count varchar(20),
  message text,
  status varchar(20) NOT NULL,
  created_at timestamptz NOT NULL,
  handled_at timestamptz,
  handled_by uuid REFERENCES platform_operators (id),
  version integer NOT NULL DEFAULT 1,
  CONSTRAINT demo_requests_status_known CHECK (status IN ('new', 'contacted', 'closed'))
);

CREATE INDEX demo_requests_created_idx ON demo_requests (created_at DESC, id);
