-- Training records: who is training on which station version, where their card
-- sits on the board, what trainers saw, and the leader's decision. Four things the
-- board blurs together stay separate here: the template (training_versions), the
-- assignment, the evidence (observations) and the decision (approvals).

-- Whether person $1 holds one of roles $2, in force now, with a scope that covers
-- station $3: the whole restaurant, the station's area, or the station itself.
-- With $4, a grant for just that one station is not enough: a station marked
-- assignScope 'area' needs someone over its whole area.
CREATE FUNCTION orientation.training_covers(uuid, text[], text, boolean DEFAULT false)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM orientation.training_sources s
    CROSS JOIN LATERAL (SELECT v.body FROM orientation.training_versions v WHERE v.import_id = s.import_id
      ORDER BY v.version DESC LIMIT 1) latest
    JOIN orientation.active_grants g ON g.person_id = $1 AND g.role = ANY($2)
    WHERE s.import_id = $3 AND s.kind = 'station' AND s.namespace = 'training'
      AND (g.scope_kind = 'restaurant'
        OR (g.scope_kind = 'area' AND latest.body->'areas' ? g.scope_key)
        OR (g.scope_kind = 'station' AND NOT $4 AND g.scope_key = s.key)))
$$;

-- The display name of whoever person $1 signs in as now. Training screens show
-- names, never sign-in addresses.
CREATE FUNCTION orientation.person_name(uuid) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT a.display_name FROM orientation.logins l JOIN orientation.accounts a ON a.email = l.email
  WHERE l.person_id = $1 AND l.valid_until IS NULL
$$;

-- Person x station version x cycle. Only the card's place on the board (stage,
-- position) ever changes, and every change bumps rev.
CREATE TABLE orientation.training_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  person_id uuid NOT NULL REFERENCES orientation.people(person_id),
  station text NOT NULL REFERENCES orientation.training_sources(import_id),
  version_id uuid NOT NULL REFERENCES orientation.training_versions(id),
  cycle integer NOT NULL DEFAULT 1 CHECK (cycle >= 1),
  -- The lane the card sits in. NULL for a station that has no lane on the board
  -- (Dishes, by the owner's decision), until someone moves it into one.
  stage text REFERENCES orientation.training_sources(import_id),
  position numeric NOT NULL,
  rev integer NOT NULL DEFAULT 0 CHECK (rev >= 0),
  assigned_by uuid NOT NULL REFERENCES orientation.people(person_id),
  assigned_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (person_id, station, cycle),
  CHECK (assigned_by <> person_id)
);
CREATE INDEX orientation_training_assignment_person ON orientation.training_assignments(person_id);
CREATE INDEX orientation_training_assignment_stage ON orientation.training_assignments(stage);

-- Backstops for what the server already refuses: only a published version of a
-- training-namespace station can be assigned, and a card only ever sits in a lane.
CREATE FUNCTION orientation.training_assignment_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Training assignments are never deleted' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' AND ((NEW.id, NEW.person_id, NEW.station, NEW.version_id, NEW.cycle, NEW.assigned_by, NEW.assigned_at)
      IS DISTINCT FROM (OLD.id, OLD.person_id, OLD.station, OLD.version_id, OLD.cycle, OLD.assigned_by, OLD.assigned_at)
      OR NEW.rev <> OLD.rev + 1) THEN
    RAISE EXCEPTION 'Only a card''s place on the board changes, one revision at a time' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'INSERT' AND NOT EXISTS (SELECT 1 FROM orientation.training_versions v
      JOIN orientation.training_sources s USING (import_id)
      JOIN orientation.training_publications p ON p.version_id = v.id
      WHERE v.id = NEW.version_id AND s.import_id = NEW.station AND s.kind = 'station' AND s.namespace = 'training') THEN
    RAISE EXCEPTION 'Only a published training station version can be assigned' USING ERRCODE = '42501';
  END IF;
  IF NEW.stage IS NOT NULL AND NOT EXISTS (SELECT 1 FROM orientation.training_sources WHERE import_id = NEW.stage AND kind = 'lane') THEN
    RAISE EXCEPTION 'A card sits only in a board lane' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER training_assignments_rules BEFORE INSERT OR UPDATE OR DELETE ON orientation.training_assignments
  FOR EACH ROW EXECUTE FUNCTION orientation.training_assignment_rules();
CREATE TRIGGER training_assignments_no_truncate BEFORE TRUNCATE ON orientation.training_assignments
  FOR EACH STATEMENT EXECUTE FUNCTION orientation.refuse_change();

-- The trainers on an assignment. Removing one writes a removal row, so who was
-- on it, and when, is always kept. Trainer reads join on current staff.
CREATE TABLE orientation.training_staff (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assignment_id uuid NOT NULL REFERENCES orientation.training_assignments(id),
  person_id uuid NOT NULL REFERENCES orientation.people(person_id),
  added_by uuid NOT NULL REFERENCES orientation.people(person_id),
  added_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX orientation_training_staff_assignment ON orientation.training_staff(assignment_id);
CREATE INDEX orientation_training_staff_person ON orientation.training_staff(person_id);
CREATE TABLE orientation.training_staff_removals (
  staff_id uuid PRIMARY KEY REFERENCES orientation.training_staff(id),
  removed_by uuid NOT NULL REFERENCES orientation.people(person_id),
  removed_at timestamptz NOT NULL DEFAULT now(),
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 500)
);
CREATE VIEW orientation.training_current_staff AS
  SELECT s.* FROM orientation.training_staff s
  WHERE NOT EXISTS (SELECT 1 FROM orientation.training_staff_removals r WHERE r.staff_id = s.id);

CREATE FUNCTION orientation.training_staff_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM orientation.training_assignments WHERE id = NEW.assignment_id AND person_id = NEW.person_id) THEN
    RAISE EXCEPTION 'Nobody trains themselves' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER training_staff_rules BEFORE INSERT ON orientation.training_staff
  FOR EACH ROW EXECUTE FUNCTION orientation.training_staff_rules();

-- What a trainer saw on one step, at one instant. Append-only: a correction is a
-- new row pointing at the row it corrects, and at most one row corrects any row.
-- Level 1 shown, 2 with help, 3 on their own. "Needs another rep" is derived:
-- the step's latest effective observation is below 3. Instants are kept to the
-- millisecond so the server and the database order them the same way.
CREATE TABLE orientation.training_observations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assignment_id uuid NOT NULL REFERENCES orientation.training_assignments(id),
  step text NOT NULL CHECK (step ~ '^step_[0-9a-f]{32}$'),
  performer uuid NOT NULL REFERENCES orientation.people(person_id),
  observer uuid NOT NULL REFERENCES orientation.people(person_id),
  observed_at timestamptz NOT NULL CHECK (observed_at = date_trunc('milliseconds', observed_at)),
  recorded_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds', now()),
  level smallint NOT NULL CHECK (level IN (1, 2, 3)),
  seen text CHECK (length(seen) BETWEEN 1 AND 1000),
  to_repeat text CHECK (length(to_repeat) BETWEEN 1 AND 1000),
  next_owner uuid REFERENCES orientation.people(person_id),
  due_shift uuid REFERENCES orientation.training_shifts(id),
  corrects uuid REFERENCES orientation.training_observations(id),
  CHECK (observer <> performer),
  CHECK (corrects IS DISTINCT FROM id)
);
CREATE INDEX orientation_training_observation_step ON orientation.training_observations(assignment_id, step);
CREATE INDEX orientation_training_observation_due ON orientation.training_observations(due_shift) WHERE due_shift IS NOT NULL;
CREATE UNIQUE INDEX orientation_training_one_correction ON orientation.training_observations(corrects) WHERE corrects IS NOT NULL;

CREATE FUNCTION orientation.training_observation_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM orientation.training_assignments a
      JOIN orientation.training_versions v ON v.id = a.version_id
      CROSS JOIN LATERAL jsonb_array_elements(v.body->'sections') sec
      CROSS JOIN LATERAL jsonb_array_elements(sec->'steps') st
      WHERE a.id = NEW.assignment_id AND a.person_id = NEW.performer AND st->>'key' = NEW.step) THEN
    RAISE EXCEPTION 'An observation is of the assigned person, on a step of the assigned version' USING ERRCODE = '23514';
  END IF;
  IF NEW.corrects IS NOT NULL AND NOT EXISTS (SELECT 1 FROM orientation.training_observations
      WHERE id = NEW.corrects AND assignment_id = NEW.assignment_id AND step = NEW.step) THEN
    RAISE EXCEPTION 'A correction is for the same assignment and step' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER training_observations_rules BEFORE INSERT ON orientation.training_observations
  FOR EACH ROW EXECUTE FUNCTION orientation.training_observation_rules();

-- Observations no later row corrects.
CREATE VIEW orientation.training_effective_observations AS
  SELECT o.* FROM orientation.training_observations o
  WHERE NOT EXISTS (SELECT 1 FROM orientation.training_observations c WHERE c.corrects = o.id);

-- A scoped leader's sign-off, pinned to the station version it was given on.
-- At most one active approval per assignment. Reopening closes it once, with a
-- dated reason, and the row is otherwise never edited.
CREATE TABLE orientation.training_approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assignment_id uuid NOT NULL REFERENCES orientation.training_assignments(id),
  version_id uuid NOT NULL REFERENCES orientation.training_versions(id),
  approved_by uuid NOT NULL REFERENCES orientation.people(person_id),
  approved_at timestamptz NOT NULL DEFAULT now(),
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
  -- The observation each step's sign-off relied on: [{step, observation}].
  evidence jsonb NOT NULL CHECK (jsonb_typeof(evidence) = 'array'),
  reopened_at timestamptz,
  reopened_by uuid REFERENCES orientation.people(person_id),
  reopen_reason text CHECK (length(reopen_reason) BETWEEN 1 AND 500),
  CHECK ((reopened_at IS NULL) = (reopened_by IS NULL) AND (reopened_at IS NULL) = (reopen_reason IS NULL)),
  CHECK (reopened_at IS NULL OR reopened_at >= approved_at)
);
CREATE INDEX orientation_training_approval_assignment ON orientation.training_approvals(assignment_id);
CREATE UNIQUE INDEX orientation_training_one_active_approval ON orientation.training_approvals(assignment_id)
  WHERE reopened_at IS NULL;

CREATE FUNCTION orientation.training_approval_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Approvals are never deleted' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM orientation.training_assignments WHERE id = NEW.assignment_id AND version_id = NEW.version_id) THEN
      RAISE EXCEPTION 'An approval is for the version the assignment pins' USING ERRCODE = '23514';
    END IF;
    IF NEW.reopened_at IS NOT NULL THEN
      RAISE EXCEPTION 'An approval starts active' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.reopened_at IS NOT NULL OR NEW.reopened_at IS NULL
     OR (NEW.id, NEW.assignment_id, NEW.version_id, NEW.approved_by, NEW.approved_at, NEW.reason, NEW.evidence)
        IS DISTINCT FROM (OLD.id, OLD.assignment_id, OLD.version_id, OLD.approved_by, OLD.approved_at, OLD.reason, OLD.evidence) THEN
    RAISE EXCEPTION 'An approval is reopened once and never edited' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER training_approvals_rules BEFORE INSERT OR UPDATE OR DELETE ON orientation.training_approvals
  FOR EACH ROW EXECUTE FUNCTION orientation.training_approval_rules();
CREATE TRIGGER training_approvals_no_truncate BEFORE TRUNCATE ON orientation.training_approvals
  FOR EACH STATEMENT EXECUTE FUNCTION orientation.refuse_change();

-- Every change to an assignment's mutable state, numbered by the rev it produced.
-- A stale write's 409 lists the events since the rev the client had.
CREATE TABLE orientation.training_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  assignment_id uuid NOT NULL REFERENCES orientation.training_assignments(id),
  rev integer NOT NULL,
  actor uuid NOT NULL REFERENCES orientation.people(person_id),
  kind text NOT NULL CHECK (kind IN ('assign', 'move', 'approve', 'reopen')),
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (assignment_id, rev)
);

CREATE TRIGGER training_staff_append_only BEFORE UPDATE OR DELETE ON orientation.training_staff
  FOR EACH ROW EXECUTE FUNCTION orientation.refuse_change();
CREATE TRIGGER training_staff_no_truncate BEFORE TRUNCATE ON orientation.training_staff
  FOR EACH STATEMENT EXECUTE FUNCTION orientation.refuse_change();
CREATE TRIGGER training_staff_removals_append_only BEFORE UPDATE OR DELETE ON orientation.training_staff_removals
  FOR EACH ROW EXECUTE FUNCTION orientation.refuse_change();
CREATE TRIGGER training_staff_removals_no_truncate BEFORE TRUNCATE ON orientation.training_staff_removals
  FOR EACH STATEMENT EXECUTE FUNCTION orientation.refuse_change();
CREATE TRIGGER training_observations_append_only BEFORE UPDATE OR DELETE ON orientation.training_observations
  FOR EACH ROW EXECUTE FUNCTION orientation.refuse_change();
CREATE TRIGGER training_observations_no_truncate BEFORE TRUNCATE ON orientation.training_observations
  FOR EACH STATEMENT EXECUTE FUNCTION orientation.refuse_change();
CREATE TRIGGER training_events_append_only BEFORE UPDATE OR DELETE ON orientation.training_events
  FOR EACH ROW EXECUTE FUNCTION orientation.refuse_change();
CREATE TRIGGER training_events_no_truncate BEFORE TRUNCATE ON orientation.training_events
  FOR EACH STATEMENT EXECUTE FUNCTION orientation.refuse_change();
