-- Additive. Never rewrite prior activity, alerts, grants, or invitation state.
ALTER TABLE orientation.accounts ADD COLUMN IF NOT EXISTS display_name text;
CREATE TABLE IF NOT EXISTS orientation.recertifications (
  email text NOT NULL REFERENCES orientation.accounts(email),
  course_version text NOT NULL, cycle integer NOT NULL CHECK (cycle >= 2),
  activity_key text NOT NULL UNIQUE,
  assigned_by text NOT NULL REFERENCES orientation.accounts(email),
  assigned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (email,course_version,cycle)
);
