-- Every platform operator confirms a password sign-in with a 6-digit code by email.
CREATE TABLE operator_login_codes (
  id uuid PRIMARY KEY,
  operator_id uuid NOT NULL REFERENCES platform_operators (id) ON DELETE CASCADE,
  challenge_hash varchar(64) NOT NULL UNIQUE,
  code_hash varchar(64),
  attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);
CREATE INDEX operator_login_codes_operator_idx ON operator_login_codes (operator_id);

-- Operator sessions so far began with a password alone. End them, so everyone uses the code.
UPDATE sessions SET revoked_at = now() WHERE audience = 'platform' AND revoked_at IS NULL;
