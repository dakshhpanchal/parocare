-- Areas: groups of nearby places, so caregivers mainly cover clients near them.
CREATE TABLE service_areas (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES agencies (id),
  name varchar(100) NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  deleted_at timestamptz,
  deleted_by uuid,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX service_areas_name_uidx ON service_areas (tenant_id, lower(name))
  WHERE deleted_at IS NULL;

-- The usual drive between two areas, stored once per pair (the smaller id first).
CREATE TABLE area_travel (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES agencies (id),
  first_area_id uuid NOT NULL,
  second_area_id uuid NOT NULL,
  minutes integer NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  deleted_at timestamptz,
  deleted_by uuid,
  version integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, first_area_id) REFERENCES service_areas (tenant_id, id),
  FOREIGN KEY (tenant_id, second_area_id) REFERENCES service_areas (tenant_id, id),
  CONSTRAINT area_travel_ordered CHECK (first_area_id < second_area_id),
  CONSTRAINT area_travel_minutes CHECK (minutes BETWEEN 0 AND 600)
);
CREATE UNIQUE INDEX area_travel_pair_uidx ON area_travel (tenant_id, first_area_id, second_area_id)
  WHERE deleted_at IS NULL;

-- Travel up to this many minutes is normal; beyond it the client is told and pays the extra.
ALTER TABLE agencies ADD COLUMN normal_travel_minutes integer NOT NULL DEFAULT 15;
ALTER TABLE agencies ADD CONSTRAINT agencies_normal_travel
  CHECK (normal_travel_minutes BETWEEN 0 AND 120);

ALTER TABLE client_locations ADD COLUMN area_id uuid;
ALTER TABLE client_locations ADD CONSTRAINT client_locations_area_fk
  FOREIGN KEY (tenant_id, area_id) REFERENCES service_areas (tenant_id, id);

-- Priority and matching attributes. EP0 is never missed; EP1 may move with the family's agreement.
ALTER TABLE client_requirements ADD COLUMN priority varchar(3) NOT NULL DEFAULT 'EP1';
ALTER TABLE client_requirements ADD COLUMN has_pets boolean NOT NULL DEFAULT false;
ALTER TABLE client_requirements ADD COLUMN smoking_home boolean NOT NULL DEFAULT false;
ALTER TABLE client_requirements ADD COLUMN gender_preference varchar(10);
ALTER TABLE client_requirements ADD COLUMN gender_strict boolean NOT NULL DEFAULT false;
ALTER TABLE client_requirements ADD CONSTRAINT client_requirements_matching CHECK (
  priority IN ('EP0', 'EP1')
  AND (gender_preference IS NULL OR gender_preference IN ('female', 'male'))
  AND (gender_preference IS NOT NULL OR NOT gender_strict)
);

ALTER TABLE caregivers ADD COLUMN gender varchar(10);
ALTER TABLE caregivers ADD COLUMN pet_allergy boolean NOT NULL DEFAULT false;
ALTER TABLE caregivers ADD COLUMN smoke_free_only boolean NOT NULL DEFAULT false;
ALTER TABLE caregivers ADD COLUMN area_ids uuid[] NOT NULL DEFAULT '{}';
ALTER TABLE caregivers ADD CONSTRAINT caregivers_gender_known
  CHECK (gender IS NULL OR gender IN ('female', 'male', 'other'));

-- The office told the client about long travel before this visit, so the extra is billed.
ALTER TABLE visits ADD COLUMN extra_travel_agreed boolean NOT NULL DEFAULT false;
-- Why an EP1 visit was moved to another day: what the family agreed to.
ALTER TABLE visits ADD COLUMN move_note varchar(500);

-- Estimated travel from the caregiver's previous visit that day: paid, and billed above normal.
ALTER TABLE timesheet_lines ADD COLUMN travel_minutes integer NOT NULL DEFAULT 0;
ALTER TABLE invoice_draft_lines ADD COLUMN travel_minutes integer NOT NULL DEFAULT 0;
