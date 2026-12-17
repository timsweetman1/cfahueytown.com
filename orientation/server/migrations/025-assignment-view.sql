-- How person $1 sees assignment $2: 'self' (the trainee), 'lead' (a leader whose
-- scope covers the station), 'staff' (a current trainer on it whose grant still
-- covers the station), or NULL. The one rule behind the board, the With-trainee
-- thread, handoffs, sync and notification delivery. Nobody leads or trains their own.
CREATE FUNCTION orientation.assignment_view(uuid, uuid) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN a.person_id = $1 THEN 'self'
    WHEN orientation.training_covers($1, '{shift_leader,owner}'::text[], a.station) THEN 'lead'
    WHEN EXISTS (SELECT 1 FROM orientation.training_current_staff cs WHERE cs.assignment_id = a.id AND cs.person_id = $1)
      AND orientation.training_covers($1, '{trainer,shift_leader,owner}'::text[], a.station) THEN 'staff' END
  FROM orientation.training_assignments a WHERE a.id = $2
$$;
