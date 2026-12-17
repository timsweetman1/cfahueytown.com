-- Stable across workers and restarts. Only signs opaque, person-bound sync
-- positions; it grants no content access. Every sync rechecks current membership.
CREATE TABLE orientation.sync_key (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  key text NOT NULL DEFAULT (gen_random_uuid()::text || gen_random_uuid()::text)
);
INSERT INTO orientation.sync_key(singleton) VALUES (true);
CREATE TRIGGER sync_key_immutable BEFORE UPDATE OR DELETE ON orientation.sync_key
  FOR EACH ROW EXECUTE FUNCTION orientation.refuse_change();
CREATE TRIGGER sync_key_no_truncate BEFORE TRUNCATE ON orientation.sync_key
  FOR EACH STATEMENT EXECUTE FUNCTION orientation.refuse_change();
