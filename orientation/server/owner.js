import {requireCapability} from './access.js';
import {requireValue} from './values.js';
import {roster} from './cycles.js';
import {version,total} from './course.js';
import {progress} from './training-rules.js';
export const ownerLabels={invited:'Invited',progress:'In progress',stalled:'Stalled',awaiting:'Awaiting observer',repeat:'Needs another rep',cleared:'Cleared',recert:'Due for recertification'};
// Counts and drill-downs use these exact sets, computed once per read.
export async function ownerRead(db,user,access,query){
 requireCapability(access,'roster.read');requireValue(user.manager,403,'Manager sign-in required.');
 const now=Date.now(),week=7*86400000;
 const rows=(await roster(db,version,total)).filter(r=>r.active&&!r.manager);
 const assignments=(await db.query(`SELECT a.id,a.person_id,v.body,a.assigned_at,
  EXISTS(SELECT 1 FROM orientation.training_approvals p WHERE p.assignment_id=a.id AND p.reopened_at IS NULL) AS approved
  FROM orientation.training_assignments a JOIN orientation.training_versions v ON v.id=a.version_id
  WHERE NOT EXISTS(SELECT 1 FROM orientation.training_assignments newer WHERE newer.person_id=a.person_id AND newer.station=a.station AND newer.cycle>a.cycle)`)).rows;
 const observations=(await db.query('SELECT assignment_id,step,level,id,corrects,observed_at AS "observedAt" FROM orientation.training_observations')).rows;
 const logins=(await db.query('SELECT email,person_id FROM orientation.logins WHERE valid_until IS NULL')).rows;
 const staff=new Set((await db.query(`SELECT DISTINCT g.person_id FROM orientation.grants g
  WHERE g.role IN ('trainer','shift_leader','admin','owner') AND g.valid_from<=now()
  AND (g.valid_until IS NULL OR g.valid_until>now())
  AND NOT EXISTS (SELECT 1 FROM orientation.grant_revocations r WHERE r.grant_id=g.id)`)).rows.map(g=>g.person_id));
 const pins=(await db.query(`SELECT DISTINCT ON (ca.person_id) ca.person_id,ca.version,ca.assigned_at,v.steps,
  (SELECT max(step+1) FILTER(WHERE passed) FROM orientation.activity a WHERE a.version=ca.version
   AND a.email IN(SELECT email FROM orientation.logins WHERE person_id=ca.person_id)) AS progress,
  (SELECT max(at) FROM orientation.activity a WHERE a.version=ca.version
   AND a.email IN(SELECT email FROM orientation.logins WHERE person_id=ca.person_id)) AS updated
  FROM orientation.course_assignments ca JOIN orientation.course_versions v USING(version)
  ORDER BY ca.person_id,ca.id DESC`)).rows;
 for(const row of rows){
  const person=logins.find(l=>l.email===row.email)?.person_id;
  const pin=pins.find(p=>p.person_id===person);
  row.total=pin?.steps??total;
  if(pin){row.progress=pin.progress??0;row.updated=pin.updated;row.assigned_at=pin.assigned_at;row.cycle=1}
  const mine=assignments.filter(a=>a.person_id===person);
  const states=mine.map(a=>({...a,...progress(a.body.sections,observations.filter(o=>o.assignment_id===a.id))}));
  const open=states.filter(a=>!a.approved),levels=open.flatMap(a=>a.steps.map(s=>s.latest?.level??null));
  const latest=Math.max(Date.parse(row.updated||row.assigned_at),...mine.map(a=>Date.parse(a.assigned_at)),...observations.filter(o=>mine.some(a=>a.id===o.assignment_id)).map(o=>Date.parse(o.observedAt)));
  row.statuses=[];
  if(!row.enrolled&&!row.staged)row.statuses.push('invited');
  if((row.progress>0&&row.progress<row.total)||open.length)row.statuses.push('progress');
  if((row.progress<row.total||open.length)&&now-latest>=week)row.statuses.push('stalled');
  if(levels.some(l=>l===null))row.statuses.push('awaiting');
  if(levels.some(l=>l!==null&&l<3))row.statuses.push('repeat');
  if(states.length&&states.every(a=>a.approved))row.statuses.push('cleared');
  if(row.cycle>1&&row.progress<row.total)row.statuses.push('recert');
  row.noAssignment=!mine.length&&!staff.has(person);
 }
 const groups=Object.fromEntries(Object.keys(ownerLabels).map(k=>[k,rows.filter(r=>r.statuses.includes(k))]));
 requireValue(!query.filter||Object.hasOwn(groups,query.filter),400,'Choose a status.');
 let failed=[];
 const exists=(await db.query("SELECT to_regclass('staging.mail_sink') AS sink")).rows[0].sink;
 if(exists){
  const column=(await db.query("SELECT 1 FROM information_schema.columns WHERE table_schema='staging' AND table_name='mail_sink' AND column_name='outcome'")).rowCount;
  if(column)failed=(await db.query("SELECT id::text,template,job_id,recorded_at FROM staging.mail_sink WHERE outcome='failed' ORDER BY id DESC")).rows;
 }
 return {labels:ownerLabels,counts:Object.fromEntries(Object.entries(groups).map(([k,v])=>[k,v.length])),
  filter:query.filter||null,rows:query.filter?groups[query.filter]:rows,
  recovery:{expired:rows.filter(r=>!r.enrolled&&r.invite_expires&&Date.parse(r.invite_expires)<=now),failed,unassigned:rows.filter(r=>r.noAssignment)}};
}
