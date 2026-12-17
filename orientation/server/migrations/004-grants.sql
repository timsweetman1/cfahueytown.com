-- Scoped, time-limited access grants. Rows are never edited: revoking writes a
-- grant_revocations row, so the history of who could do what is always kept.
CREATE TABLE orientation.grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  person_id uuid NOT NULL REFERENCES orientation.people(person_id),
  role text NOT NULL CHECK (role IN ('learner','trainer','shift_leader','owner','admin')),
  scope_kind text NOT NULL CHECK (scope_kind IN ('restaurant','area','station')),
  scope_key text NOT NULL DEFAULT '',
  valid_from timestamptz NOT NULL DEFAULT now(),
  valid_until timestamptz,
  -- NULL only for grants written by a migration or by a new manager account.
  granted_by uuid REFERENCES orientation.people(person_id),
  granted_at timestamptz NOT NULL DEFAULT now(),
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
  CHECK ((scope_kind = 'restaurant') = (scope_key = '')),
  CHECK (scope_kind = 'restaurant' OR role IN ('learner','trainer','shift_leader')),
  CHECK (valid_until IS NULL OR valid_until > valid_from),
  -- Nobody grants themselves access.
  CHECK (granted_by IS DISTINCT FROM person_id)
);
CREATE INDEX orientation_grant_person ON orientation.grants(person_id);

CREATE TABLE orientation.grant_revocations (
  grant_id uuid PRIMARY KEY REFERENCES orientation.grants(id),
  revoked_by uuid NOT NULL REFERENCES orientation.people(person_id),
  revoked_at timestamptz NOT NULL DEFAULT now(),
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 500)
);

-- Grants in force right now: started, not expired, not revoked.
CREATE VIEW orientation.active_grants AS
  SELECT g.* FROM orientation.grants g
  WHERE g.valid_from <= now() AND (g.valid_until IS NULL OR g.valid_until > now())
    AND NOT EXISTS (SELECT 1 FROM orientation.grant_revocations r WHERE r.grant_id = g.id);

CREATE TRIGGER grants_append_only BEFORE UPDATE OR DELETE ON orientation.grants
  FOR EACH ROW EXECUTE FUNCTION orientation.refuse_change();
CREATE TRIGGER grants_no_truncate BEFORE TRUNCATE ON orientation.grants
  FOR EACH STATEMENT EXECUTE FUNCTION orientation.refuse_change();
CREATE TRIGGER grant_revocations_append_only BEFORE UPDATE OR DELETE ON orientation.grant_revocations
  FOR EACH ROW EXECUTE FUNCTION orientation.refuse_change();
CREATE TRIGGER grant_revocations_no_truncate BEFORE TRUNCATE ON orientation.grant_revocations
  FOR EACH STATEMENT EXECUTE FUNCTION orientation.refuse_change();

-- Cut-over: every manager account keeps its access as an owner grant. From here
-- grants decide access. accounts.manager stays as the existing target protection.
INSERT INTO orientation.grants(person_id, role, scope_kind, reason)
  SELECT l.person_id, 'owner', 'restaurant', 'Backfilled from accounts.manager'
  FROM orientation.accounts a JOIN orientation.logins l ON l.email = a.email AND l.valid_until IS NULL
  WHERE a.manager ORDER BY a.email;

-- A manager account created later (for example by the release bootstrap) gets
-- the owner grant too, so the flag and the grants never disagree.
CREATE OR REPLACE FUNCTION orientation.person_for_new_account() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE pid uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM orientation.logins WHERE email = NEW.email) THEN RETURN NEW; END IF;
  INSERT INTO orientation.people(created_at) VALUES (NEW.created_at) RETURNING person_id INTO pid;
  INSERT INTO orientation.logins(person_id, email, valid_from, reason) VALUES (pid, NEW.email, NEW.created_at, 'New account');
  IF NEW.manager THEN
    INSERT INTO orientation.grants(person_id, role, scope_kind, reason)
      VALUES (pid, 'owner', 'restaurant', 'New manager account');
  END IF;
  RETURN NEW;
END $$;
