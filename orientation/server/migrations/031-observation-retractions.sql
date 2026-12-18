-- Undo is append-only: a NULL-level correction retracts its target and never
-- becomes evidence itself. Existing observations and course rows stay intact.
ALTER TABLE orientation.training_observations
  ALTER COLUMN level DROP NOT NULL,
  DROP CONSTRAINT training_observations_level_check,
  ADD CONSTRAINT training_observations_level_check
    CHECK ((level IS NULL AND corrects IS NOT NULL) OR level IN (1,2,3)),
  -- CHECK accepts UNKNOWN, so explicitly reject NULL with no target as well.
  ADD CONSTRAINT training_observations_retraction_target
    CHECK (level IS NOT NULL OR corrects IS NOT NULL),
  ADD CONSTRAINT training_observations_retraction_empty
    CHECK (level IS NOT NULL OR
      (seen IS NULL AND to_repeat IS NULL AND next_owner IS NULL AND due_shift IS NULL));

CREATE OR REPLACE VIEW orientation.training_effective_observations AS
  SELECT o.* FROM orientation.training_observations o
  WHERE o.level IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM orientation.training_observations c WHERE c.corrects = o.id);

-- Keep the original assignment/step trigger and the one-correction index.
CREATE FUNCTION orientation.training_retraction_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM orientation.training_observations WHERE id = NEW.corrects AND level IS NULL) THEN
    RAISE EXCEPTION 'A retraction cannot be corrected or retracted' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER training_retractions_rules BEFORE INSERT ON orientation.training_observations
  FOR EACH ROW EXECUTE FUNCTION orientation.training_retraction_rules();
