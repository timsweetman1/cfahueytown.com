-- Notification jobs name who to tell and what about, by id only: never a message
-- body, a note or a preview. The worker rechecks the recipient's access before
-- each delivery and drops the job if they can no longer read the subject.
CREATE TABLE orientation.notification_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('thread', 'channel', 'handoff', 'digest')),
  -- The thread message, channel message or handoff. NULL for a digest.
  subject uuid,
  recipient uuid NOT NULL REFERENCES orientation.people(person_id),
  digest_date date,
  queued_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz,
  outcome text CHECK (outcome IN ('delivered', 'dropped')),
  drop_reason text CHECK (drop_reason IN ('not_member', 'not_owner', 'resolved', 'unsubscribed')),
  CHECK ((kind = 'digest') = (subject IS NULL) AND (kind = 'digest') = (digest_date IS NOT NULL)),
  CHECK ((settled_at IS NULL) = (outcome IS NULL)),
  CHECK (drop_reason IS NULL OR outcome = 'dropped'),
  CHECK (outcome IS DISTINCT FROM 'dropped' OR drop_reason IS NOT NULL)
);
CREATE UNIQUE INDEX orientation_notification_once ON orientation.notification_jobs(kind, subject, recipient) WHERE subject IS NOT NULL;
CREATE UNIQUE INDEX orientation_notification_digest_once ON orientation.notification_jobs(recipient, digest_date) WHERE kind = 'digest';
CREATE INDEX orientation_notification_pending ON orientation.notification_jobs(queued_at) WHERE settled_at IS NULL;

-- A job is settled once, and nothing else about it changes.
CREATE FUNCTION orientation.notification_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Notification jobs are never deleted' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.settled_at IS NOT NULL THEN RAISE EXCEPTION 'A job starts queued' USING ERRCODE = '23514'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.settled_at IS NOT NULL OR NEW.settled_at IS NULL
     OR to_jsonb(NEW) - 'settled_at' - 'outcome' - 'drop_reason' IS DISTINCT FROM to_jsonb(OLD) - 'settled_at' - 'outcome' - 'drop_reason' THEN
    RAISE EXCEPTION 'A notification job is settled once and never edited' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER notification_jobs_rules BEFORE INSERT OR UPDATE OR DELETE ON orientation.notification_jobs
  FOR EACH ROW EXECUTE FUNCTION orientation.notification_rules();
CREATE TRIGGER notification_jobs_no_truncate BEFORE TRUNCATE ON orientation.notification_jobs
  FOR EACH STATEMENT EXECUTE FUNCTION orientation.refuse_change();

-- A leader's opt-in to the daily supervisor digest. No row means not subscribed.
-- The first choice writes rev 1; each later one bumps rev by one.
CREATE TABLE orientation.digest_subscriptions (
  person_id uuid PRIMARY KEY REFERENCES orientation.people(person_id),
  enabled boolean NOT NULL,
  rev integer NOT NULL CHECK (rev >= 1),
  changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION orientation.digest_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Digest choices are never deleted' USING ERRCODE = '42501';
  END IF;
  IF (TG_OP = 'INSERT' AND NEW.rev <> 1) OR (TG_OP = 'UPDATE' AND (NEW.person_id <> OLD.person_id OR NEW.rev <> OLD.rev + 1)) THEN
    RAISE EXCEPTION 'A digest choice changes one revision at a time' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER digest_subscriptions_rules BEFORE INSERT OR UPDATE OR DELETE ON orientation.digest_subscriptions
  FOR EACH ROW EXECUTE FUNCTION orientation.digest_rules();
CREATE TRIGGER digest_subscriptions_no_truncate BEFORE TRUNCATE ON orientation.digest_subscriptions
  FOR EACH STATEMENT EXECUTE FUNCTION orientation.refuse_change();
