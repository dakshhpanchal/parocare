-- In-app notices may name the client; the email copy of the same notice must not.
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS email_body text;
