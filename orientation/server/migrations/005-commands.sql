-- Client command ids. A write stores its result under (person, command id) in
-- the same transaction, so a retried request returns the original result.
CREATE TABLE orientation.commands (
  person_id uuid NOT NULL REFERENCES orientation.people(person_id),
  command_id uuid NOT NULL,
  op text NOT NULL,
  request_hash text NOT NULL,
  result jsonb NOT NULL,
  at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (person_id, command_id)
);
CREATE TRIGGER commands_append_only BEFORE UPDATE OR DELETE ON orientation.commands
  FOR EACH ROW EXECUTE FUNCTION orientation.refuse_change();
CREATE TRIGGER commands_no_truncate BEFORE TRUNCATE ON orientation.commands
  FOR EACH STATEMENT EXECUTE FUNCTION orientation.refuse_change();
