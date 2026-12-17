-- Versioned courses beside the original 2026-11-16.1. That course keeps its
-- release, files and activity rows exactly as they are; nothing here touches them.
-- A version name has no dot or colon, so it can never collide with
-- 2026-11-16.1 or one of its recertification keys in orientation.activity.

-- One row per version. The manifest (steps, per-file sha256, captions and the
-- assignment rule) never changes once written: a change is a new version.
CREATE TABLE orientation.course_versions (
  version text PRIMARY KEY CHECK (version ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
  manifest jsonb NOT NULL,
  manifest_sha256 text NOT NULL CHECK (manifest_sha256 ~ '^[0-9a-f]{64}$'),
  steps integer NOT NULL CHECK (steps > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES orientation.people(person_id)
);

-- Draft, published or disabled, as dated events. The latest row is in force.
CREATE TABLE orientation.course_version_status (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  version text NOT NULL REFERENCES orientation.course_versions(version),
  status text NOT NULL CHECK (status IN ('draft','published','disabled')),
  at timestamptz NOT NULL DEFAULT now(),
  set_by uuid REFERENCES orientation.people(person_id),
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 500)
);
CREATE INDEX orientation_course_status_version ON orientation.course_version_status(version, id DESC);

-- Captions and transcripts. They are small and served by the function itself;
-- clips live in the private object store. The hash is checked on the way in.
CREATE TABLE orientation.course_files (
  version text NOT NULL REFERENCES orientation.course_versions(version),
  name text NOT NULL CHECK (name ~ '^[a-z0-9][a-z0-9-]*\.(vtt|txt)$'),
  bytes bytea NOT NULL,
  sha256 text NOT NULL CHECK (sha256 = encode(sha256(bytes), 'hex')),
  PRIMARY KEY (version, name)
);

-- Who takes which version. A person with no row takes 2026-11-16.1, as every
-- learner always has. The latest row is the person's pinned version, and a
-- new release or a disabled version never moves anyone.
CREATE TABLE orientation.course_assignments (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  person_id uuid NOT NULL REFERENCES orientation.people(person_id),
  version text NOT NULL REFERENCES orientation.course_versions(version),
  assigned_at timestamptz NOT NULL DEFAULT now(),
  assigned_by uuid REFERENCES orientation.people(person_id),
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
  CHECK (assigned_by IS DISTINCT FROM person_id)
);
CREATE INDEX orientation_course_assignment_person ON orientation.course_assignments(person_id, id DESC);

CREATE TRIGGER course_versions_append_only BEFORE UPDATE OR DELETE ON orientation.course_versions
  FOR EACH ROW EXECUTE FUNCTION orientation.refuse_change();
CREATE TRIGGER course_versions_no_truncate BEFORE TRUNCATE ON orientation.course_versions
  FOR EACH STATEMENT EXECUTE FUNCTION orientation.refuse_change();
CREATE TRIGGER course_version_status_append_only BEFORE UPDATE OR DELETE ON orientation.course_version_status
  FOR EACH ROW EXECUTE FUNCTION orientation.refuse_change();
CREATE TRIGGER course_version_status_no_truncate BEFORE TRUNCATE ON orientation.course_version_status
  FOR EACH STATEMENT EXECUTE FUNCTION orientation.refuse_change();
CREATE TRIGGER course_files_append_only BEFORE UPDATE OR DELETE ON orientation.course_files
  FOR EACH ROW EXECUTE FUNCTION orientation.refuse_change();
CREATE TRIGGER course_files_no_truncate BEFORE TRUNCATE ON orientation.course_files
  FOR EACH STATEMENT EXECUTE FUNCTION orientation.refuse_change();
CREATE TRIGGER course_assignments_append_only BEFORE UPDATE OR DELETE ON orientation.course_assignments
  FOR EACH ROW EXECUTE FUNCTION orientation.refuse_change();
CREATE TRIGGER course_assignments_no_truncate BEFORE TRUNCATE ON orientation.course_assignments
  FOR EACH STATEMENT EXECUTE FUNCTION orientation.refuse_change();
