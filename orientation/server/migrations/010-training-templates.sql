-- Training templates imported from a reviewed board snapshot. Every imported
-- object (lane, template card, checklist, station) keeps its source importId as
-- its identity, and its content lives in immutable, numbered versions. A
-- reimport that changes nothing writes nothing; any change writes a new version.
CREATE TABLE orientation.training_sources (
  import_id text PRIMARY KEY CHECK (import_id ~ '^(list|card|checklist|station)_[0-9a-f]{32}$'),
  kind text NOT NULL CHECK (kind IN ('lane','template','checklist','station')),
  -- The board an object came from, named by the importId of the lane that holds
  -- its template cards. A reimport retires only its own board's objects.
  board text NOT NULL CHECK (board ~ '^list_[0-9a-f]{32}$'),
  -- Restricted objects (the leadership track) are never assigned and never leave owner views.
  namespace text NOT NULL CHECK (namespace IN ('training','restricted')),
  -- Public slug for lanes and stations, fixed at first import so a rename keeps it.
  -- Station keys are what station-scoped grants name, so they are unique across boards.
  key text CHECK (key ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (kind, key),
  CHECK ((key IS NOT NULL) = (kind IN ('lane','station'))),
  CHECK (namespace = 'training' OR kind IN ('template','checklist')),
  CHECK (split_part(import_id, '_', 1) = CASE kind WHEN 'lane' THEN 'list' WHEN 'template' THEN 'card' ELSE kind END)
);

CREATE TABLE orientation.training_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  import_id text NOT NULL REFERENCES orientation.training_sources(import_id),
  version integer NOT NULL CHECK (version >= 1),
  body jsonb NOT NULL CHECK (jsonb_typeof(body) = 'object'),
  body_hash text NOT NULL CHECK (body_hash ~ '^[0-9a-f]{64}$'),
  -- One id per import run, so a run's writes can be listed together.
  run_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (import_id, version)
);

-- Versions are numbered 1, 2, 3 ... per object with no gaps. The importer holds a
-- lock while it writes; this is the backstop.
CREATE FUNCTION orientation.training_version_in_order() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.version <> coalesce((SELECT max(version) FROM orientation.training_versions WHERE import_id = NEW.import_id), 0) + 1 THEN
    RAISE EXCEPTION 'Training versions are numbered in order' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER training_versions_in_order BEFORE INSERT ON orientation.training_versions
  FOR EACH ROW EXECUTE FUNCTION orientation.training_version_in_order();

-- A version is a draft until an owner publishes it. Publishing is an event, never an edit.
CREATE TABLE orientation.training_publications (
  version_id uuid PRIMARY KEY REFERENCES orientation.training_versions(id),
  published_by uuid NOT NULL REFERENCES orientation.people(person_id),
  published_at timestamptz NOT NULL DEFAULT now(),
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 500)
);

CREATE TRIGGER training_sources_append_only BEFORE UPDATE OR DELETE ON orientation.training_sources
  FOR EACH ROW EXECUTE FUNCTION orientation.refuse_change();
CREATE TRIGGER training_sources_no_truncate BEFORE TRUNCATE ON orientation.training_sources
  FOR EACH STATEMENT EXECUTE FUNCTION orientation.refuse_change();
CREATE TRIGGER training_versions_append_only BEFORE UPDATE OR DELETE ON orientation.training_versions
  FOR EACH ROW EXECUTE FUNCTION orientation.refuse_change();
CREATE TRIGGER training_versions_no_truncate BEFORE TRUNCATE ON orientation.training_versions
  FOR EACH STATEMENT EXECUTE FUNCTION orientation.refuse_change();
CREATE TRIGGER training_publications_append_only BEFORE UPDATE OR DELETE ON orientation.training_publications
  FOR EACH ROW EXECUTE FUNCTION orientation.refuse_change();
CREATE TRIGGER training_publications_no_truncate BEFORE TRUNCATE ON orientation.training_publications
  FOR EACH STATEMENT EXECUTE FUNCTION orientation.refuse_change();

-- The newest version of every imported object, and whether an owner published it.
CREATE VIEW orientation.training_latest AS
  SELECT DISTINCT ON (v.import_id) s.import_id, s.kind, s.board, s.namespace, s.key,
    v.id AS version_id, v.version, v.body, v.body_hash,
    coalesce((v.body->>'retired')::boolean, false) AS retired,
    EXISTS (SELECT 1 FROM orientation.training_publications p WHERE p.version_id = v.id) AS published
  FROM orientation.training_versions v JOIN orientation.training_sources s USING (import_id)
  ORDER BY v.import_id, v.version DESC;

-- The newest published version of every object. New assignments pin these.
CREATE VIEW orientation.training_published AS
  SELECT DISTINCT ON (v.import_id) v.import_id, v.id AS version_id, v.version, v.body,
    coalesce((v.body->>'retired')::boolean, false) AS retired
  FROM orientation.training_versions v JOIN orientation.training_publications p ON p.version_id = v.id
  ORDER BY v.import_id, v.version DESC;
