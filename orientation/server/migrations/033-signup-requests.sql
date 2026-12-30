CREATE TABLE IF NOT EXISTS orientation.signup_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  name text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','declined','existing')),
  reviewed_at timestamptz,
  reviewed_by text,
  notified_at timestamptz,
  CHECK ((status = 'pending') = (reviewed_at IS NULL)),
  CHECK ((status = 'pending') = (reviewed_by IS NULL))
);
CREATE INDEX IF NOT EXISTS orientation_pending_signups ON orientation.signup_requests(requested_at,id) WHERE status='pending';
