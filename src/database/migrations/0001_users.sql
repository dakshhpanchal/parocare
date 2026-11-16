-- Keep this file aligned with src/modules/users/infrastructure/user.table.ts.
-- tenant_id is the first column of every secondary index.

CREATE TABLE users (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  email varchar(320) NOT NULL,
  name varchar(200) NOT NULL,
  password_hash varchar(255) NOT NULL,
  is_active boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  deleted_at timestamptz,
  deleted_by uuid,
  version integer NOT NULL DEFAULT 1,
  CONSTRAINT users_version_positive CHECK (version >= 1)
);

CREATE UNIQUE INDEX users_tenant_email_active_uidx
  ON users (tenant_id, email)
  WHERE deleted_at IS NULL;

CREATE INDEX users_tenant_id_active_idx
  ON users (tenant_id, id)
  WHERE deleted_at IS NULL;

CREATE INDEX users_tenant_created_active_idx
  ON users (tenant_id, created_at, id)
  WHERE deleted_at IS NULL;
