-- A shift belongs to the local business date in America/Chicago on which it
-- starts, so an overnight shift belongs to its start date. Its instants are
-- stored in UTC, computed once from the local wall times when the shift is made.
CREATE TABLE orientation.training_shifts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_date date NOT NULL,
  label text NOT NULL CHECK (label ~ '^[a-z0-9][a-z0-9-]{0,31}$'),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_date, label),
  CHECK (ends_at > starts_at AND ends_at - starts_at <= interval '18 hours'),
  CHECK ((starts_at AT TIME ZONE 'America/Chicago')::date = business_date)
);
CREATE INDEX orientation_training_shift_start ON orientation.training_shifts(starts_at);

CREATE TRIGGER training_shifts_append_only BEFORE UPDATE OR DELETE ON orientation.training_shifts
  FOR EACH ROW EXECUTE FUNCTION orientation.refuse_change();
CREATE TRIGGER training_shifts_no_truncate BEFORE TRUNCATE ON orientation.training_shifts
  FOR EACH STATEMENT EXECUTE FUNCTION orientation.refuse_change();
