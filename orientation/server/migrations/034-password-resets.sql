-- A designated manager can claim a first login by proving control of their
-- mailbox, so a bootstrap job can exist before there is an accounts row.
CREATE TABLE IF NOT EXISTS orientation.password_resets (
  email text PRIMARY KEY,
  id uuid NOT NULL UNIQUE,
  bootstrap boolean NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  expires timestamptz NOT NULL,
  token_hash text,
  sent_at timestamptz
);
CREATE INDEX IF NOT EXISTS orientation_pending_resets ON orientation.password_resets(requested_at)
  WHERE sent_at IS NULL;

-- Any other credential change, including an owner revoking and later reissuing
-- access, retires the outstanding link. Preparing an initial invitation only
-- fills its invite_hash and can coexist with a requested recovery email.
CREATE OR REPLACE FUNCTION orientation.clear_password_reset() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM orientation.password_resets WHERE email=OLD.email;
  RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER account_credentials_clear_reset AFTER UPDATE ON orientation.accounts
  FOR EACH ROW WHEN (OLD.password_hash IS DISTINCT FROM NEW.password_hash
    OR OLD.active IS DISTINCT FROM NEW.active OR OLD.manager IS DISTINCT FROM NEW.manager
    OR OLD.invite_expires IS DISTINCT FROM NEW.invite_expires)
  EXECUTE FUNCTION orientation.clear_password_reset();
CREATE OR REPLACE TRIGGER account_deletion_clears_reset AFTER DELETE ON orientation.accounts
  FOR EACH ROW EXECUTE FUNCTION orientation.clear_password_reset();
