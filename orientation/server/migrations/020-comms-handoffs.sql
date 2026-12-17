-- Staff handoffs. A trainer or leader passes an assignment's next step to a named
-- next owner, who acknowledges it. Staff only: no learner op reads these tables.
-- What the trainee may see goes in shared_steps, a separate table with no link
-- back to the handoff, so no learner query can reach a handoff by joining.
CREATE TABLE orientation.handoffs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assignment_id uuid NOT NULL REFERENCES orientation.training_assignments(id),
  -- A follow-up, or a request that someone observe the step again.
  kind text NOT NULL CHECK (kind IN ('follow_up', 'observation')),
  step text CHECK (step ~ '^step_[0-9a-f]{32}$'),
  note text NOT NULL CHECK (length(note) BETWEEN 1 AND 2000),
  author uuid NOT NULL REFERENCES orientation.people(person_id),
  posted_at timestamptz NOT NULL DEFAULT now(),
  next_owner uuid NOT NULL REFERENCES orientation.people(person_id),
  due_shift uuid REFERENCES orientation.training_shifts(id),
  acknowledged_at timestamptz,
  acknowledged_by uuid REFERENCES orientation.people(person_id),
  -- The shift under way when it was acknowledged, if one was.
  acknowledged_shift uuid REFERENCES orientation.training_shifts(id),
  rev integer NOT NULL DEFAULT 0 CHECK (rev >= 0),
  CHECK ((acknowledged_at IS NULL) = (acknowledged_by IS NULL)),
  CHECK (acknowledged_shift IS NULL OR acknowledged_at IS NOT NULL),
  CHECK (acknowledged_at IS NULL OR acknowledged_at >= posted_at)
);
CREATE INDEX orientation_handoff_assignment ON orientation.handoffs(assignment_id, posted_at);
CREATE INDEX orientation_handoff_open_owner ON orientation.handoffs(next_owner) WHERE acknowledged_at IS NULL;

-- Only the next owner and the acknowledgment ever change, one revision at a
-- time. An acknowledgment is final, and the trainee is never a next owner.
CREATE FUNCTION orientation.handoff_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Handoffs are never deleted' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM orientation.training_assignments WHERE id = NEW.assignment_id AND person_id = NEW.next_owner) THEN
    RAISE EXCEPTION 'The trainee is never a handoff''s next owner' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.acknowledged_at IS NOT NULL OR NEW.rev <> 0 THEN
      RAISE EXCEPTION 'A handoff starts open' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.assignment_id, NEW.kind, NEW.step, NEW.note, NEW.author, NEW.posted_at, NEW.due_shift)
      IS DISTINCT FROM (OLD.id, OLD.assignment_id, OLD.kind, OLD.step, OLD.note, OLD.author, OLD.posted_at, OLD.due_shift)
     OR NEW.rev <> OLD.rev + 1
     OR (OLD.acknowledged_at IS NOT NULL AND (NEW.acknowledged_at, NEW.acknowledged_by, NEW.acknowledged_shift, NEW.next_owner)
       IS DISTINCT FROM (OLD.acknowledged_at, OLD.acknowledged_by, OLD.acknowledged_shift, OLD.next_owner)) THEN
    RAISE EXCEPTION 'Only an open handoff''s owner or acknowledgment changes, one revision at a time' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER handoffs_rules BEFORE INSERT OR UPDATE OR DELETE ON orientation.handoffs
  FOR EACH ROW EXECUTE FUNCTION orientation.handoff_rules();
CREATE TRIGGER handoffs_no_truncate BEFORE TRUNCATE ON orientation.handoffs
  FOR EACH STATEMENT EXECUTE FUNCTION orientation.refuse_change();

-- Who did what to a handoff, and when, numbered by the rev it produced.
CREATE TABLE orientation.handoff_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  handoff_id uuid NOT NULL REFERENCES orientation.handoffs(id),
  rev integer NOT NULL,
  actor uuid NOT NULL REFERENCES orientation.people(person_id),
  kind text NOT NULL CHECK (kind IN ('post', 'acknowledge', 'reassign')),
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (handoff_id, rev)
);
CREATE TRIGGER handoff_events_append_only BEFORE UPDATE OR DELETE ON orientation.handoff_events
  FOR EACH ROW EXECUTE FUNCTION orientation.refuse_change();
CREATE TRIGGER handoff_events_no_truncate BEFORE TRUNCATE ON orientation.handoff_events
  FOR EACH STATEMENT EXECUTE FUNCTION orientation.refuse_change();

-- The next step the trainee is shown: plain words, a step and a shift, never the
-- staff note. The latest row per assignment is the current one. Append-only.
CREATE TABLE orientation.shared_steps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assignment_id uuid NOT NULL REFERENCES orientation.training_assignments(id),
  step text CHECK (step ~ '^step_[0-9a-f]{32}$'),
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 280),
  due_shift uuid REFERENCES orientation.training_shifts(id),
  set_by uuid NOT NULL REFERENCES orientation.people(person_id),
  set_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX orientation_shared_step_assignment ON orientation.shared_steps(assignment_id, set_at);
CREATE TRIGGER shared_steps_append_only BEFORE UPDATE OR DELETE ON orientation.shared_steps
  FOR EACH ROW EXECUTE FUNCTION orientation.refuse_change();
CREATE TRIGGER shared_steps_no_truncate BEFORE TRUNCATE ON orientation.shared_steps
  FOR EACH STATEMENT EXECUTE FUNCTION orientation.refuse_change();
