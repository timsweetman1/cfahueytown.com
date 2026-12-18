import {requireCapability} from './access.js';
import {requireValue} from './values.js';
import {roster} from './cycles.js';
import {version,total} from './course.js';
import {latestOrder,progress} from './training-rules.js';
export const ownerLabels={invited:'Invited',progress:'In progress',stalled:'Stalled',awaiting:'Awaiting observer',repeat:'Needs another rep',cleared:'Cleared',recert:'Due for recertification'};
// Read the latest pin and current staff status by open login. Activity
// follows a person across all their addresses.
async function peopleByEmail(db){
 const {rows}=await db.query(`WITH pins AS (
   SELECT DISTINCT ON (person_id) person_id,version,assigned_at FROM orientation.course_assignments
   ORDER BY person_id,id DESC
 ), activity AS (
   SELECT p.person_id,max(a.step+1) FILTER (WHERE a.passed) AS progress,max(a.at) AS updated
   FROM pins p JOIN orientation.logins h USING(person_id)
   JOIN orientation.activity a ON a.email=h.email AND a.version=p.version GROUP BY p.person_id
 )
 SELECT l.email,l.person_id,p.assigned_at,v.steps,a.progress,a.updated,
   EXISTS (SELECT 1 FROM orientation.active_grants g WHERE g.person_id=l.person_id
     AND g.role IN ('trainer','shift_leader','admin','owner')) AS staff
 FROM orientation.logins l LEFT JOIN pins p USING(person_id)
 LEFT JOIN orientation.course_versions v ON v.version=p.version
 LEFT JOIN activity a ON a.person_id=l.person_id WHERE l.valid_until IS NULL`);
 return new Map(rows.map(row=>[row.email,row]));
}

async function assignmentsByPerson(db){
 // Staleness includes all observations, even corrections and retractions.
 // Step levels use only effective observations on the current assignment.
 const {rows}=await db.query(`WITH current_cards AS MATERIALIZED (
   SELECT DISTINCT ON (person_id,station) id,person_id,version_id,assigned_at
   FROM orientation.training_assignments ORDER BY person_id,station,cycle DESC
 ), latest AS (
   SELECT DISTINCT ON (assignment_id,step) assignment_id,step,level
   FROM orientation.training_effective_observations WHERE assignment_id IN (SELECT id FROM current_cards)
   ORDER BY assignment_id,step,${latestOrder}
 )
 SELECT a.person_id,a.assigned_at,v.body->'sections' AS sections,p.id IS NOT NULL AS approved,
   seen.last_seen,obs.levels
 FROM current_cards a JOIN orientation.training_versions v ON v.id=a.version_id
 LEFT JOIN orientation.training_approvals p ON p.assignment_id=a.id AND p.reopened_at IS NULL
 LEFT JOIN (SELECT assignment_id,max(observed_at) AS last_seen FROM orientation.training_observations
   GROUP BY assignment_id) seen ON seen.assignment_id=a.id
 LEFT JOIN (SELECT assignment_id,json_agg(json_build_object('step',step,'level',level)) AS levels
   FROM latest GROUP BY assignment_id) obs ON obs.assignment_id=a.id`);
 const grouped=new Map();
 for(const row of rows){
  if(!grouped.has(row.person_id))grouped.set(row.person_id,[]);
  grouped.get(row.person_id).push(row);
 }
 return grouped;
}

async function failedDeliveries(db){
 const column=await db.query(`SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('staging.mail_sink')
   AND attname='outcome' AND NOT attisdropped`);
 if(!column.rowCount)return [];
 return (await db.query("SELECT id::text,template,job_id,recorded_at FROM staging.mail_sink WHERE outcome='failed' ORDER BY id DESC")).rows;
}

// Counts and drill-downs use these exact sets, computed once per read.
export async function ownerRead(db,user,access,query){
 requireCapability(access,'roster.read');requireValue(user.manager,403,'Manager sign-in required.');
 const now=Date.now(),week=7*86400000;
 const [accounts,assignments,people,failed]=await Promise.all([
  roster(db,version,total),assignmentsByPerson(db),peopleByEmail(db),failedDeliveries(db)
 ]);
 const rows=accounts.filter(r=>r.active&&!r.manager);
 for(const row of rows){
  const person=people.get(row.email);
  row.total=person?.steps??total;
  if(person?.steps){row.progress=person.progress??0;row.updated=person.updated;row.assigned_at=person.assigned_at;row.cycle=1}
  const mine=assignments.get(person?.person_id)||[];
  const open=mine.filter(a=>!a.approved);
  const levels=open.flatMap(a=>progress(a.sections,a.levels||[]).steps.map(s=>s.latest?.level??null));
  const latest=mine.reduce((at,a)=>Math.max(at,Date.parse(a.assigned_at),a.last_seen?Date.parse(a.last_seen):-Infinity),
    Date.parse(row.updated||row.assigned_at));
  row.statuses=[];
  if(!row.enrolled&&!row.staged)row.statuses.push('invited');
  if((row.progress>0&&row.progress<row.total)||open.length)row.statuses.push('progress');
  if((row.progress<row.total||open.length)&&now-latest>=week)row.statuses.push('stalled');
  if(levels.some(l=>l===null))row.statuses.push('awaiting');
  if(levels.some(l=>l!==null&&l<3))row.statuses.push('repeat');
  if(mine.length&&!open.length)row.statuses.push('cleared');
  if(row.cycle>1&&row.progress<row.total)row.statuses.push('recert');
  row.noAssignment=!mine.length&&!person?.staff;
 }
 const groups=Object.fromEntries(Object.keys(ownerLabels).map(k=>[k,rows.filter(r=>r.statuses.includes(k))]));
 requireValue(!query.filter||Object.hasOwn(groups,query.filter),400,'Choose a status.');
 return {labels:ownerLabels,counts:Object.fromEntries(Object.entries(groups).map(([k,v])=>[k,v.length])),
  filter:query.filter||null,rows:query.filter?groups[query.filter]:rows,
  recovery:{expired:rows.filter(r=>!r.enrolled&&r.invite_expires&&Date.parse(r.invite_expires)<=now),failed,unassigned:rows.filter(r=>r.noAssignment)}};
}
