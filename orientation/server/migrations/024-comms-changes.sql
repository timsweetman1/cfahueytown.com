-- What changed, for the sync op: ids and an audience, never text. A reader takes
-- rows by the transaction that wrote them (txid), never by id: ids are handed out
-- before commit, so a later id can commit first. Every transaction below a
-- snapshot's xmin has finished, so the window [cursor, xmin) is complete, and
-- back-to-back windows see each committed change exactly once.
CREATE TABLE orientation.changes (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  txid xid8 NOT NULL DEFAULT pg_current_xact_id(),
  -- board: a card moved or its staff changed (staff only). progress: evidence or a
  -- decision the trainee also sees. handoff (staff only). shared: the trainee's
  -- next step. thread, channel: a new message. read: one person's read marker.
  audience text NOT NULL CHECK (audience IN ('board', 'progress', 'handoff', 'shared', 'thread', 'channel', 'read')),
  assignment_id uuid,
  -- The thread, channel or handoff the change is in.
  container uuid,
  -- For 'read', the only person the change concerns.
  person_id uuid,
  at timestamptz NOT NULL DEFAULT now(),
  CHECK ((audience = 'read') = (person_id IS NOT NULL))
);
CREATE INDEX orientation_changes_txid ON orientation.changes(txid);
CREATE TRIGGER changes_append_only BEFORE UPDATE OR DELETE ON orientation.changes
  FOR EACH ROW EXECUTE FUNCTION orientation.refuse_change();
CREATE TRIGGER changes_no_truncate BEFORE TRUNCATE ON orientation.changes
  FOR EACH STATEMENT EXECUTE FUNCTION orientation.refuse_change();

CREATE FUNCTION orientation.log_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE audience text; assignment uuid; container uuid; person uuid;
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'training_events' THEN
      audience := CASE WHEN NEW.kind IN ('approve', 'reopen') THEN 'progress' ELSE 'board' END;
      assignment := NEW.assignment_id;
    WHEN 'training_observations' THEN audience := 'progress'; assignment := NEW.assignment_id;
    WHEN 'training_staff' THEN audience := 'board'; assignment := NEW.assignment_id;
    WHEN 'training_staff_removals' THEN
      audience := 'board';
      SELECT s.assignment_id INTO assignment FROM orientation.training_staff s WHERE s.id = NEW.staff_id;
    WHEN 'handoffs' THEN audience := 'handoff'; assignment := NEW.assignment_id; container := NEW.id;
    WHEN 'shared_steps' THEN audience := 'shared'; assignment := NEW.assignment_id;
    WHEN 'thread_messages' THEN
      audience := 'thread'; container := NEW.thread_id;
      SELECT t.assignment_id INTO assignment FROM orientation.threads t WHERE t.id = NEW.thread_id;
    WHEN 'thread_reads' THEN
      audience := 'read'; container := NEW.thread_id; person := NEW.person_id;
      SELECT t.assignment_id INTO assignment FROM orientation.threads t WHERE t.id = NEW.thread_id;
    WHEN 'channel_messages' THEN audience := 'channel'; container := NEW.channel_id;
    WHEN 'channel_reads' THEN audience := 'read'; container := NEW.channel_id; person := NEW.person_id;
  END CASE;
  INSERT INTO orientation.changes(audience, assignment_id, container, person_id) VALUES (audience, assignment, container, person);
  RETURN NULL;
END $$;

CREATE TRIGGER training_events_changes AFTER INSERT ON orientation.training_events
  FOR EACH ROW EXECUTE FUNCTION orientation.log_change();
CREATE TRIGGER training_observations_changes AFTER INSERT ON orientation.training_observations
  FOR EACH ROW EXECUTE FUNCTION orientation.log_change();
CREATE TRIGGER training_staff_changes AFTER INSERT ON orientation.training_staff
  FOR EACH ROW EXECUTE FUNCTION orientation.log_change();
CREATE TRIGGER training_staff_removals_changes AFTER INSERT ON orientation.training_staff_removals
  FOR EACH ROW EXECUTE FUNCTION orientation.log_change();
CREATE TRIGGER handoffs_changes AFTER INSERT OR UPDATE ON orientation.handoffs
  FOR EACH ROW EXECUTE FUNCTION orientation.log_change();
CREATE TRIGGER shared_steps_changes AFTER INSERT ON orientation.shared_steps
  FOR EACH ROW EXECUTE FUNCTION orientation.log_change();
CREATE TRIGGER thread_messages_changes AFTER INSERT ON orientation.thread_messages
  FOR EACH ROW EXECUTE FUNCTION orientation.log_change();
CREATE TRIGGER thread_reads_changes AFTER INSERT OR UPDATE ON orientation.thread_reads
  FOR EACH ROW EXECUTE FUNCTION orientation.log_change();
CREATE TRIGGER channel_messages_changes AFTER INSERT ON orientation.channel_messages
  FOR EACH ROW EXECUTE FUNCTION orientation.log_change();
CREATE TRIGGER channel_reads_changes AFTER INSERT OR UPDATE ON orientation.channel_reads
  FOR EACH ROW EXECUTE FUNCTION orientation.log_change();
