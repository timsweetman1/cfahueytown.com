import {requireValue} from './values.js';
export function requireAdmin(access){
 requireValue(access.capabilities.has('grants.admin')||access.capabilities.has('templates.publish'),403,'You do not have access to this.');
}
export async function adminRead(db,access,query){
 requireAdmin(access);
 if(query.action==='audit'){
  const {rows}=await db.query(`SELECT command_id::text AS id,op,person_id::text AS actor,at,
     NULL::text AS version,NULL::int AS step FROM orientation.commands
   UNION ALL SELECT id::text,'training.'||kind,actor::text,at,NULL,NULL FROM orientation.training_events
   UNION ALL SELECT a.request_id::text,'checkpoint.missed',l.person_id::text,a.at,a.version,a.step+1
     FROM orientation.activity a LEFT JOIN orientation.logins l ON l.email=a.email
     WHERE NOT a.passed AND $1
   ORDER BY at,id`,[access.capabilities.has('roster.read')]);
  return {rows};
 }
 const {rows:releases}=await db.query(`SELECT v.version,coalesce((SELECT s.status FROM orientation.course_version_status s
  WHERE s.version=v.version ORDER BY s.id DESC LIMIT 1),'draft') AS status FROM orientation.course_versions v
  UNION ALL SELECT version,'published' FROM orientation.release ORDER BY version`);
 return {releases};
}
