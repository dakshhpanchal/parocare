-- Keep aligned with the clients, caregivers and skills table definitions.
-- Only adds columns and tables, so the version before this one still runs on the result.

-- Clients -------------------------------------------------------------------------------------

-- When a hospitalized client is expected home. For information: it changes no visit by itself.
ALTER TABLE clients ADD COLUMN expected_return_on date;
ALTER TABLE client_status_history ADD COLUMN expected_return_on date;

-- Each change to a client's health details, with the text before and after it. The audit log
-- names only the field, because it must not hold health information.
CREATE TABLE client_health_history (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES agencies (id),
  client_id uuid NOT NULL,
  field varchar(20) NOT NULL,
  before text,
  after text,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  deleted_at timestamptz,
  deleted_by uuid,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, client_id) REFERENCES clients (tenant_id, id),
  CONSTRAINT client_health_history_field_known
    CHECK (field IN ('allergies', 'medicalNotes', 'carePlan')),
  CONSTRAINT client_health_history_changed CHECK (before IS DISTINCT FROM after)
);
CREATE INDEX client_health_history_lookup_idx ON client_health_history (tenant_id, client_id, seq);

-- Credentials ---------------------------------------------------------------------------------

-- Who checked a credential, and when. For information: eligibility does not use it.
ALTER TABLE caregiver_credentials ADD COLUMN verified_by uuid;
ALTER TABLE caregiver_credentials ADD COLUMN verified_at timestamptz;
ALTER TABLE caregiver_credentials ADD CONSTRAINT caregiver_credentials_verified
  CHECK ((verified_by IS NULL) = (verified_at IS NULL));

-- Each change to a credential with its details before and after, so a renewal keeps old dates.
CREATE TABLE caregiver_credential_history (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES agencies (id),
  caregiver_id uuid NOT NULL,
  credential_id uuid NOT NULL,
  event varchar(20) NOT NULL,
  before jsonb,
  after jsonb NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  deleted_at timestamptz,
  deleted_by uuid,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, caregiver_id) REFERENCES caregivers (tenant_id, id),
  FOREIGN KEY (tenant_id, credential_id) REFERENCES caregiver_credentials (tenant_id, id),
  CONSTRAINT caregiver_credential_history_event_known
    CHECK (event IN ('added', 'changed', 'verified', 'unverified')),
  CONSTRAINT caregiver_credential_history_before CHECK ((event = 'added') = (before IS NULL))
);
CREATE INDEX caregiver_credential_history_lookup_idx
  ON caregiver_credential_history (tenant_id, caregiver_id, seq);

-- History is only ever added to, by the rule migration 0008 made for incidents ----------------

CREATE TRIGGER client_status_history_no_update_or_delete
  BEFORE UPDATE OR DELETE ON client_status_history
  FOR EACH ROW EXECUTE FUNCTION history_reject_change();
CREATE TRIGGER client_status_history_no_truncate
  BEFORE TRUNCATE ON client_status_history
  FOR EACH STATEMENT EXECUTE FUNCTION history_reject_change();
CREATE TRIGGER client_health_history_no_update_or_delete
  BEFORE UPDATE OR DELETE ON client_health_history
  FOR EACH ROW EXECUTE FUNCTION history_reject_change();
CREATE TRIGGER client_health_history_no_truncate
  BEFORE TRUNCATE ON client_health_history
  FOR EACH STATEMENT EXECUTE FUNCTION history_reject_change();
CREATE TRIGGER caregiver_credential_history_no_update_or_delete
  BEFORE UPDATE OR DELETE ON caregiver_credential_history
  FOR EACH ROW EXECUTE FUNCTION history_reject_change();
CREATE TRIGGER caregiver_credential_history_no_truncate
  BEFORE TRUNCATE ON caregiver_credential_history
  FOR EACH STATEMENT EXECUTE FUNCTION history_reject_change();

-- Skills --------------------------------------------------------------------------------------

-- The skills an agency uses. Caregivers and client requirements keep them by name.
CREATE TABLE skills (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES agencies (id),
  name text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  deleted_at timestamptz,
  deleted_by uuid,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CONSTRAINT skills_name_present CHECK (btrim(name) <> '')
);
CREATE UNIQUE INDEX skills_name_uidx ON skills (tenant_id, lower(name)) WHERE deleted_at IS NULL;

-- Each agency starts with the skills it already uses. Spellings that differ only in capitals or
-- spacing become one, written the way it is used most. Anything else stays separate for a
-- person to merge. Nobody loses a skill or a match by this.
INSERT INTO skills (id, tenant_id, name, created_at, updated_at, created_by, updated_by)
SELECT gen_random_uuid(), tenant_id, name, now(), now(),
  '00000000-0000-0000-0000-000000000000', '00000000-0000-0000-0000-000000000000'
FROM (
  SELECT DISTINCT ON (tenant_id, lower(name)) tenant_id, name
  FROM (
    SELECT tenant_id, btrim(regexp_replace(skill, '\s+', ' ', 'g')) AS name, count(*) AS uses
    FROM (
      SELECT tenant_id, unnest(skills) AS skill FROM caregivers WHERE deleted_at IS NULL
      UNION ALL
      SELECT tenant_id, unnest(required_skills) FROM client_requirements WHERE deleted_at IS NULL
    ) AS used
    GROUP BY 1, 2
  ) AS spellings
  WHERE name <> ''
  ORDER BY tenant_id, lower(name), uses DESC, name COLLATE "C"
) AS chosen;

-- Records take the agency's spelling, in the order they had. Versions stay as they are: nobody
-- edited these records.
UPDATE caregivers AS person SET skills = tidy.skills
FROM (
  SELECT id, array_agg(name ORDER BY place) AS skills
  FROM (
    SELECT held.id, skills.name, min(item.place) AS place
    FROM caregivers AS held
    CROSS JOIN LATERAL unnest(held.skills) WITH ORDINALITY AS item (skill, place)
    JOIN skills ON skills.tenant_id = held.tenant_id
      AND lower(skills.name) = lower(btrim(regexp_replace(item.skill, '\s+', ' ', 'g')))
    WHERE held.deleted_at IS NULL
    GROUP BY held.id, skills.name
  ) AS matched
  GROUP BY id
) AS tidy
WHERE person.id = tidy.id AND person.skills <> tidy.skills;

UPDATE client_requirements AS need SET required_skills = tidy.skills
FROM (
  SELECT id, array_agg(name ORDER BY place) AS skills
  FROM (
    SELECT asked.id, skills.name, min(item.place) AS place
    FROM client_requirements AS asked
    CROSS JOIN LATERAL unnest(asked.required_skills) WITH ORDINALITY AS item (skill, place)
    JOIN skills ON skills.tenant_id = asked.tenant_id
      AND lower(skills.name) = lower(btrim(regexp_replace(item.skill, '\s+', ' ', 'g')))
    WHERE asked.deleted_at IS NULL
    GROUP BY asked.id, skills.name
  ) AS matched
  GROUP BY id
) AS tidy
WHERE need.id = tidy.id AND need.required_skills <> tidy.skills;
