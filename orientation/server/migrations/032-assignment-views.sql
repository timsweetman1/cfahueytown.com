-- The existing station policy (012), expressed as a set. Lists resolve the
-- current grants and newest station areas once per statement. Never persist
-- membership or change an assignment, a grant or a read marker.
CREATE FUNCTION orientation.covered_stations(uuid, text[], boolean DEFAULT false)
RETURNS TABLE (station text) LANGUAGE sql STABLE AS $$
  SELECT DISTINCT s.import_id FROM orientation.training_sources s
  CROSS JOIN LATERAL (SELECT v.body FROM orientation.training_versions v WHERE v.import_id=s.import_id
    ORDER BY v.version DESC LIMIT 1) latest
  JOIN orientation.active_grants g ON g.person_id=$1 AND g.role=ANY($2)
  WHERE s.kind='station' AND s.namespace='training'
    AND (g.scope_kind='restaurant'
      OR (g.scope_kind='area' AND latest.body->'areas' ? g.scope_key)
      OR (g.scope_kind='station' AND NOT $3 AND g.scope_key=s.key))
$$;

CREATE OR REPLACE FUNCTION orientation.training_covers(uuid, text[], text, boolean DEFAULT false)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM orientation.covered_stations($1,$2,$4) WHERE station=$3)
$$;

-- The audience order in 025 matters. Nobody leads or trains themselves.
CREATE FUNCTION orientation.assignment_views(uuid, uuid DEFAULT NULL)
RETURNS TABLE (assignment_id uuid, audience text) LANGUAGE sql STABLE AS $$
  SELECT a.id,CASE WHEN a.person_id=$1 THEN 'self'
    WHEN a.station IN (SELECT station FROM orientation.covered_stations($1,'{shift_leader,owner}')) THEN 'lead'
    WHEN EXISTS (SELECT 1 FROM orientation.training_current_staff cs
      WHERE cs.assignment_id=a.id AND cs.person_id=$1)
      AND a.station IN (SELECT station FROM orientation.covered_stations($1,'{trainer,shift_leader,owner}')) THEN 'staff' END
  FROM orientation.training_assignments a WHERE $2 IS NULL OR a.id=$2
$$;

-- Keep the same entry points for locked writes, detail reads, sync and mail.
CREATE OR REPLACE FUNCTION orientation.assignment_view(uuid, uuid) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT audience FROM orientation.assignment_views($1,$2) WHERE assignment_id=$2
$$;

-- As in 022, NULL means a shift channel. One row for each allowed scope.
CREATE FUNCTION orientation.channel_scopes(uuid)
RETURNS TABLE (station text) LANGUAGE sql STABLE AS $$
  SELECT station FROM orientation.covered_stations($1,'{trainer,shift_leader,owner}')
  UNION ALL
  SELECT NULL::text WHERE EXISTS (SELECT 1 FROM orientation.active_grants g
    WHERE g.person_id=$1 AND g.role IN ('trainer','shift_leader','owner'))
$$;

CREATE OR REPLACE FUNCTION orientation.channel_member(uuid, text) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM orientation.channel_scopes($1) WHERE station IS NOT DISTINCT FROM $2)
$$;
