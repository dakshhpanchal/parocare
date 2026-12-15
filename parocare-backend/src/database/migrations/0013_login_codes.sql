-- Sign-in codes: Owners and Admins confirm a password sign-in with a 6-digit code by email.
CREATE TABLE login_codes (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  challenge_hash varchar(64) NOT NULL UNIQUE,
  -- Empty until the code is written, at send time or for an on-screen demo code.
  code_hash varchar(64),
  attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);
CREATE INDEX login_codes_user_idx ON login_codes (user_id);
