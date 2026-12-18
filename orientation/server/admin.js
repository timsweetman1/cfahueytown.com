import {requireValue} from './values.js';
export function requireAdmin(access){
 requireValue(access.capabilities.has('grants.admin')||access.capabilities.has('templates.publish'),403,'You do not have access to this.');
}
export async function adminRead(db,access,query){
 requireAdmin(access);
 if(query.action==='audit'){
  const {rows}=await db.query(`SELECT command_id::text AS id,op,person_id::text AS actor,at FROM orientation.commands
   UNION ALL SELECT id::text,'training.'||kind,actor::text,at FROM orientation.training_events ORDER BY at,id`);
  return {rows};
 }
 const {rows:releases}=await db.query(`SELECT v.version,coalesce((SELECT s.status FROM orientation.course_version_status s
  WHERE s.version=v.version ORDER BY s.id DESC LIMIT 1),'draft') AS status FROM orientation.course_versions v
  UNION ALL SELECT version,'published' FROM orientation.release ORDER BY version`);
 return {releases};
}
