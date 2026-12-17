-- Staff channels: one per station and one per shift. Learners never read them.
-- Membership is never stored. It comes from grants in force, checked on every
-- read and again before every delivery: a station channel is for staff whose
-- grant covers the station; a shift channel is for anyone holding a staff role.
CREATE TABLE orientation.channels (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('station', 'shift')),
  station text UNIQUE REFERENCES orientation.training_sources(import_id),
  shift_id uuid UNIQUE REFERENCES orientation.training_shifts(id),
  last_seq integer NOT NULL DEFAULT 0 CHECK (last_seq >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'station') = (station IS NOT NULL) AND (kind = 'shift') = (shift_id IS NOT NULL))
);
CREATE TRIGGER channels_rules BEFORE INSERT OR UPDATE OR DELETE ON orientation.channels
  FOR EACH ROW EXECUTE FUNCTION orientation.counter_rules();
CREATE TRIGGER channels_no_truncate BEFORE TRUNCATE ON orientation.channels
  FOR EACH STATEMENT EXECUTE FUNCTION orientation.refuse_change();

-- Whether person $1 may read the channel for station $2, or (with $2 NULL) a
-- shift channel, now. One rule for opening, reading and delivering.
CREATE FUNCTION orientation.channel_member(uuid, text) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN $2 IS NOT NULL THEN orientation.training_covers($1, '{trainer,shift_leader,owner}'::text[], $2)
    ELSE EXISTS (SELECT 1 FROM orientation.active_grants g
      WHERE g.person_id = $1 AND g.role IN ('trainer', 'shift_leader', 'owner')) END
$$;

CREATE TABLE orientation.channel_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id uuid NOT NULL REFERENCES orientation.channels(id),
  seq integer NOT NULL CHECK (seq >= 1),
  author uuid NOT NULL REFERENCES orientation.people(person_id),
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 2000),
  sent_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (channel_id, seq)
);
CREATE TRIGGER channel_messages_rules BEFORE INSERT ON orientation.channel_messages
  FOR EACH ROW EXECUTE FUNCTION orientation.message_rules('channels', 'channel_id');
CREATE TRIGGER channel_messages_append_only BEFORE UPDATE OR DELETE ON orientation.channel_messages
  FOR EACH ROW EXECUTE FUNCTION orientation.refuse_change();
CREATE TRIGGER channel_messages_no_truncate BEFORE TRUNCATE ON orientation.channel_messages
  FOR EACH STATEMENT EXECUTE FUNCTION orientation.refuse_change();

CREATE TABLE orientation.channel_reads (
  person_id uuid NOT NULL REFERENCES orientation.people(person_id),
  channel_id uuid NOT NULL REFERENCES orientation.channels(id),
  last_seq integer NOT NULL CHECK (last_seq >= 0),
  read_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (person_id, channel_id)
);
CREATE TRIGGER channel_reads_rules BEFORE INSERT OR UPDATE OR DELETE ON orientation.channel_reads
  FOR EACH ROW EXECUTE FUNCTION orientation.read_marker_rules('channels', 'channel_id');
CREATE TRIGGER channel_reads_no_truncate BEFORE TRUNCATE ON orientation.channel_reads
  FOR EACH STATEMENT EXECUTE FUNCTION orientation.refuse_change();
