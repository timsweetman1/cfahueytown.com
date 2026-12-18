-- Stable person ids. Email-keyed tables stay exactly as they are and are never
-- rekeyed. New tables reference person_id instead of an address.
CREATE TABLE orientation.people (
  person_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Which address each person signs in with, and when. At most one open login per
-- address and per person. A login is closed once and never edited or deleted.
CREATE TABLE orientation.logins (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  person_id uuid NOT NULL REFERENCES orientation.people(person_id),
  -- Deferred so a login change can open the new login before it creates the account row.
  email text NOT NULL REFERENCES orientation.accounts(email) DEFERRABLE INITIALLY DEFERRED,
  valid_from timestamptz NOT NULL DEFAULT now(),
  valid_until timestamptz,
  opened_by uuid REFERENCES orientation.people(person_id),
  closed_by uuid REFERENCES orientation.people(person_id),
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
  close_reason text CHECK (length(close_reason) BETWEEN 1 AND 500),
  CHECK (valid_until IS NULL OR valid_until >= valid_from),
  CHECK ((valid_until IS NULL) = (close_reason IS NULL))
);
CREATE UNIQUE INDEX orientation_login_open_email ON orientation.logins(email) WHERE valid_until IS NULL;
CREATE UNIQUE INDEX orientation_login_open_person ON orientation.logins(person_id) WHERE valid_until IS NULL;
CREATE INDEX orientation_login_person ON orientation.logins(person_id);
CREATE INDEX orientation_login_email ON orientation.logins(email);

-- One person per existing account, holding that address since the account began.
WITH pending AS (
  SELECT email, created_at, gen_random_uuid() AS person_id FROM orientation.accounts
), made AS (
  INSERT INTO orientation.people(person_id, created_at) SELECT person_id, created_at FROM pending
)
INSERT INTO orientation.logins(person_id, email, valid_from, reason)
  SELECT person_id, email, created_at, 'Backfilled from an existing account' FROM pending ORDER BY email;

CREATE FUNCTION orientation.refuse_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'orientation.% is append-only', TG_TABLE_NAME USING ERRCODE = '42501';
END $$;
CREATE TRIGGER people_append_only BEFORE UPDATE OR DELETE ON orientation.people
  FOR EACH ROW EXECUTE FUNCTION orientation.refuse_change();
CREATE TRIGGER people_no_truncate BEFORE TRUNCATE ON orientation.people
  FOR EACH STATEMENT EXECUTE FUNCTION orientation.refuse_change();

CREATE FUNCTION orientation.close_login_once() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'orientation.logins rows are never deleted' USING ERRCODE = '42501';
  END IF;
  IF OLD.valid_until IS NOT NULL OR NEW.valid_until IS NULL
     OR (NEW.id, NEW.person_id, NEW.email, NEW.valid_from, NEW.opened_by, NEW.reason)
        IS DISTINCT FROM (OLD.id, OLD.person_id, OLD.email, OLD.valid_from, OLD.opened_by, OLD.reason) THEN
    RAISE EXCEPTION 'A login is closed once and never edited' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER logins_close_once BEFORE UPDATE OR DELETE ON orientation.logins
  FOR EACH ROW EXECUTE FUNCTION orientation.close_login_once();
CREATE TRIGGER logins_no_truncate BEFORE TRUNCATE ON orientation.logins
  FOR EACH STATEMENT EXECUTE FUNCTION orientation.refuse_change();

-- Today's invite and import code still creates accounts. An address that has
-- never had a login becomes a new person, so that code needs no change.
CREATE FUNCTION orientation.person_for_new_account() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE pid uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM orientation.logins WHERE email = NEW.email) THEN RETURN NEW; END IF;
  INSERT INTO orientation.people(created_at) VALUES (NEW.created_at) RETURNING person_id INTO pid;
  INSERT INTO orientation.logins(person_id, email, valid_from, reason) VALUES (pid, NEW.email, NEW.created_at, 'New account');
  RETURN NEW;
END $$;
CREATE TRIGGER accounts_new_person AFTER INSERT ON orientation.accounts
  FOR EACH ROW EXECUTE FUNCTION orientation.person_for_new_account();

-- An address released by a login change still keys the earlier holder's
-- orientation records, so it is never given to anyone again. The server refuses
-- this with a clear message first; this trigger is the backstop.
CREATE FUNCTION orientation.address_released(text) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM orientation.logins WHERE email = $1)
     AND NOT EXISTS (SELECT 1 FROM orientation.logins WHERE email = $1 AND valid_until IS NULL)
$$;
CREATE FUNCTION orientation.keep_released_closed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.active AND NOT OLD.active AND orientation.address_released(NEW.email) THEN
    RAISE EXCEPTION 'A released address is never reassigned' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER accounts_keep_released_closed BEFORE UPDATE ON orientation.accounts
  FOR EACH ROW EXECUTE FUNCTION orientation.keep_released_closed();

-- Every address the current holder of $1 has signed in with, so a person's
-- orientation records follow them across a login change. Empty for a released
-- address. An address with no login at all is its own.
CREATE FUNCTION orientation.person_emails(text) RETURNS text[] LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN EXISTS (SELECT 1 FROM orientation.logins WHERE email = $1 AND valid_until IS NULL) THEN
      (SELECT array_agg(h.email ORDER BY h.email) FROM orientation.logins cur
         JOIN orientation.logins h ON h.person_id = cur.person_id
        WHERE cur.email = $1 AND cur.valid_until IS NULL)
    WHEN EXISTS (SELECT 1 FROM orientation.logins WHERE email = $1) THEN '{}'::text[]
    ELSE ARRAY[$1] END
$$;
