-- Wrong passwords in a row, per agency account or platform operator. A completed sign-in
-- sets the count back to zero.
CREATE TABLE login_attempts (
  audience varchar(20) NOT NULL,
  subject_id uuid NOT NULL,
  failures integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  PRIMARY KEY (audience, subject_id)
);
