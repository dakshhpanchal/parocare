-- Preserve the existing single-column references and all grants. PostgreSQL
-- validates existing rows as part of this migration's transaction.
ALTER TABLE users ADD CONSTRAINT users_tenant_id_id_unique UNIQUE (tenant_id, id);
ALTER TABLE user_roles ADD CONSTRAINT user_roles_account_fk
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id) ON DELETE CASCADE;
ALTER TABLE user_permissions ADD CONSTRAINT user_permissions_account_fk
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id) ON DELETE CASCADE;
ALTER TABLE login_codes ADD CONSTRAINT login_codes_account_fk
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id) ON DELETE CASCADE;
ALTER TABLE one_time_tokens ADD CONSTRAINT one_time_tokens_account_fk
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id) ON DELETE CASCADE;
ALTER TABLE caregivers ADD CONSTRAINT caregivers_account_fk
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id);
