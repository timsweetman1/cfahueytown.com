-- Rules shared by every message audience. A container (thread or channel) only
-- ever moves its last_seq up by one; nothing else on it changes.
CREATE FUNCTION orientation.counter_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'orientation.% rows are never deleted', TG_TABLE_NAME USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.last_seq <> 0 THEN RAISE EXCEPTION 'A conversation starts empty' USING ERRCODE = '23514'; END IF;
    RETURN NEW;
  END IF;
  IF to_jsonb(NEW) - 'last_seq' IS DISTINCT FROM to_jsonb(OLD) - 'last_seq' OR NEW.last_seq <> OLD.last_seq + 1 THEN
    RAISE EXCEPTION 'Only orientation.%.last_seq changes, one message at a time', TG_TABLE_NAME USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;

-- A message takes exactly the number its container just reached.
-- TG_ARGV: the container table, then the message's column naming it.
CREATE FUNCTION orientation.message_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE current_seq integer;
BEGIN
  EXECUTE format('SELECT last_seq FROM orientation.%I WHERE id = $1', TG_ARGV[0])
    INTO current_seq USING (to_jsonb(NEW)->>TG_ARGV[1])::uuid;
  IF current_seq IS DISTINCT FROM NEW.seq THEN
    RAISE EXCEPTION 'A message takes its conversation''s next number' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

-- A read marker only moves forward, never past the last message, and is never removed.
CREATE FUNCTION orientation.read_marker_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE current_seq integer;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Read markers are never deleted' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' AND (to_jsonb(NEW) - 'last_seq' - 'read_at' IS DISTINCT FROM to_jsonb(OLD) - 'last_seq' - 'read_at'
      OR NEW.last_seq < OLD.last_seq) THEN
    RAISE EXCEPTION 'A read marker only moves forward' USING ERRCODE = '42501';
  END IF;
  EXECUTE format('SELECT last_seq FROM orientation.%I WHERE id = $1', TG_ARGV[0])
    INTO current_seq USING (to_jsonb(NEW)->>TG_ARGV[1])::uuid;
  IF NEW.last_seq > current_seq THEN
    RAISE EXCEPTION 'A read marker never passes the last message' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

-- With-trainee threads: one per assignment. The trainee and the staff who can see
-- the assignment (its current trainers, and leaders over the station) read it.
-- Membership is never stored: it is the assignment's access rule, applied per read.
CREATE TABLE orientation.threads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assignment_id uuid NOT NULL UNIQUE REFERENCES orientation.training_assignments(id),
  last_seq integer NOT NULL DEFAULT 0 CHECK (last_seq >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER threads_rules BEFORE INSERT OR UPDATE OR DELETE ON orientation.threads
  FOR EACH ROW EXECUTE FUNCTION orientation.counter_rules();
CREATE TRIGGER threads_no_truncate BEFORE TRUNCATE ON orientation.threads
  FOR EACH STATEMENT EXECUTE FUNCTION orientation.refuse_change();

CREATE TABLE orientation.thread_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_id uuid NOT NULL REFERENCES orientation.threads(id),
  seq integer NOT NULL CHECK (seq >= 1),
  author uuid NOT NULL REFERENCES orientation.people(person_id),
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 2000),
  sent_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (thread_id, seq)
);
CREATE TRIGGER thread_messages_rules BEFORE INSERT ON orientation.thread_messages
  FOR EACH ROW EXECUTE FUNCTION orientation.message_rules('threads', 'thread_id');
CREATE TRIGGER thread_messages_append_only BEFORE UPDATE OR DELETE ON orientation.thread_messages
  FOR EACH ROW EXECUTE FUNCTION orientation.refuse_change();
CREATE TRIGGER thread_messages_no_truncate BEFORE TRUNCATE ON orientation.thread_messages
  FOR EACH STATEMENT EXECUTE FUNCTION orientation.refuse_change();

-- Per person, the last message they have read in a thread.
CREATE TABLE orientation.thread_reads (
  person_id uuid NOT NULL REFERENCES orientation.people(person_id),
  thread_id uuid NOT NULL REFERENCES orientation.threads(id),
  last_seq integer NOT NULL CHECK (last_seq >= 0),
  read_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (person_id, thread_id)
);
CREATE TRIGGER thread_reads_rules BEFORE INSERT OR UPDATE OR DELETE ON orientation.thread_reads
  FOR EACH ROW EXECUTE FUNCTION orientation.read_marker_rules('threads', 'thread_id');
CREATE TRIGGER thread_reads_no_truncate BEFORE TRUNCATE ON orientation.thread_reads
  FOR EACH STATEMENT EXECUTE FUNCTION orientation.refuse_change();
