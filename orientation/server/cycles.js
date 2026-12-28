import {randomUUID} from 'node:crypto';
import {recheckOwner} from './access.js';
import {hasPeople,ownedBy,personSince} from './persons.js';
import {disposableDatabase} from './environment.js';
import {transaction} from './transaction.js';
import {digest,normalize,requireValue} from './values.js';

const installed=new WeakSet();
export async function hasVersions(db){
  if(installed.has(db))return true;
  const {rows:[row]}=await db.query("SELECT to_regclass('orientation.course_assignments') IS NOT NULL AS ready");
  if(row.ready)installed.add(db);
  return row.ready;
}

// The material version stays fixed. Only the activity key changes on a new
// attempt. Resolve both together for the player, progress writes and media.
export const versionLock=61723095;
const latestPin=person=>`SELECT ca.version,ca.assigned_at,v.steps,st.status
  FROM (SELECT version,assigned_at FROM orientation.course_assignments
    WHERE person_id=${person} ORDER BY id DESC LIMIT 1) ca
  JOIN orientation.course_versions v USING(version)
  JOIN LATERAL (SELECT status FROM orientation.course_version_status s
    WHERE s.version=ca.version ORDER BY s.id DESC LIMIT 1) st ON true`;
const latestRound=(owned,version)=>`SELECT cycle,activity_key,assigned_at
  FROM orientation.recertifications WHERE ${owned} AND course_version=${version}
  ORDER BY cycle DESC LIMIT 1`;
export const currentPin=`SELECT pin.version,pin.status,coalesce(rc.cycle,1) AS cycle,
    coalesce(rc.activity_key,pin.version) AS "cycleKey"
  FROM orientation.logins l
  CROSS JOIN LATERAL (${latestPin('l.person_id')}) pin
  LEFT JOIN LATERAL (${latestRound(ownedBy(true,'email','l.email'),'pin.version')}) rc ON true
  WHERE l.email=$1 AND l.valid_until IS NULL`;

// The original attempt keeps its immutable release key. A repeat has its own
// activity namespace. Both point to the same version of the learning material.
// Once people exist, a person's records follow them across a login change.
export async function currentCycle(db,email,version){
  const people=await hasPeople(db);
  const {rows}=await db.query(`SELECT cycle, activity_key AS "cycleKey", assigned_at
    FROM orientation.recertifications WHERE ${ownedBy(people,'email','$1')} AND course_version=$2
    ORDER BY cycle DESC LIMIT 1`,[email,version]);
  return rows[0]||{cycle:1,cycleKey:version,assigned_at:null};
}
export async function evidence(db,email,key,total){
  const people=await hasPeople(db);
  const r=await db.query(`SELECT request_id AS receipt, at AS completed_at, response
    FROM orientation.activity WHERE ${ownedBy(people,'email','$1')} AND version=$2 AND step=$3 AND passed
    ORDER BY at,request_id LIMIT 1`,[email,key,total-1]);
  return decode(r.rows[0]);
}
function decode(row){
  let statements=[];
  if(row?.response){
    try{const parsed=JSON.parse(row.response);
      if(Array.isArray(parsed)&&parsed.every(s=>typeof s==='string'))statements=parsed;
    }catch{/* Historical imports may have a timestamp without a statement snapshot. */}
  }
  return {receipt:row?.receipt??null,completed_at:row?.completed_at??null,acknowledgments:statements};
}
// Display course steps starting at 1. Retain every historical miss in the
// count, even when the old course allowed multiple attempts at one step.
const activityStats=`coalesce(max(a.step+1),0) AS progress,count(*) FILTER(WHERE NOT a.passed) AS retries,
  coalesce(array_agg(DISTINCT a.step+1 ORDER BY a.step+1) FILTER(WHERE NOT a.passed),'{}') AS "missedSteps"`;

export async function history(db,input,version,total){
  const email=normalize(input.email);
  // A released address is not a learner any more: its person is found under
  // the address they sign in with now.
  const people=await hasPeople(db),owned=ownedBy(people,'email','$1');
  // A new pin alone never creates a new attempt. Preserve the first assignment date.
  const versions=people&&await hasVersions(db)?`UNION ALL (
    SELECT DISTINCT ON (ca.version) 1,ca.version,ca.assigned_at,ca.assigned_by::text,ca.version,v.steps
    FROM orientation.logins l JOIN orientation.course_assignments ca USING(person_id)
    JOIN orientation.course_versions v USING(version)
    WHERE l.email=$1 AND l.valid_until IS NULL ORDER BY ca.version,ca.id)
    UNION ALL
    SELECT r.cycle,r.activity_key,r.assigned_at,r.assigned_by,r.course_version,v.steps
    FROM orientation.recertifications r JOIN orientation.course_versions v ON v.version=r.course_version
    WHERE ${ownedBy(people,'r.email','$1')}`:'';
  const {rows}=await db.query(`WITH rounds AS (
    SELECT 1 AS cycle,$2::text AS k,${personSince(people,'$1','created_at')} AS assigned_at,NULL::text AS assigned_by,
      $2::text AS version,$3::int AS total
      FROM orientation.accounts WHERE email=$1 AND NOT manager${people?' AND NOT orientation.address_released($1)':''}
    UNION ALL
    SELECT cycle,activity_key,assigned_at,assigned_by,course_version,$3 FROM orientation.recertifications
      WHERE ${owned} AND course_version=$2
    ${versions}
    )
    SELECT r.*,stat.*,sign.receipt,sign.completed_at,sign.response
    FROM rounds r
    LEFT JOIN LATERAL (SELECT ${activityStats} FROM orientation.activity a
      WHERE ${owned} AND version=r.k) stat ON true
    LEFT JOIN LATERAL (SELECT at AS completed_at,request_id AS receipt,response
      FROM orientation.activity WHERE ${owned} AND version=r.k AND step=r.total-1 AND passed
      ORDER BY at,request_id LIMIT 1) sign ON true ORDER BY r.assigned_at DESC,r.cycle DESC`,[email,version,total]);
  requireValue(rows.length,404,'Learner not found.');
  return {cycles:rows.map(({k,retries,receipt,completed_at,response,...row})=>({
    ...row,cycleKey:k,retries:Number(retries),...decode({receipt,completed_at,response})
  }))};
}
export async function recertify(db,actor,input,{version,total,config}){
  requireValue(actor?.manager,403,'Manager sign-in required.');
  requireValue(Array.isArray(input.people)&&input.people.length>0&&input.people.length<=500,400,'Select 1 to 500 learners.');
  const wanted=new Map();
  for(const p of input.people){
    const mail=normalize(p?.email);
    requireValue(mail&&!wanted.has(mail)&&typeof p.cycleKey==='string'&&p.cycleKey.length<=128,400,'Review the selected learners.');
    requireValue(!config.managers.some(m=>m.addressHash===digest(mail)),403,'Manager access cannot be changed.');
    wanted.set(mail,p.cycleKey);
  }
  return transaction(db,async client=>{
    const people=await recheckOwner(client,actor);
    const emails=[...wanted.keys()].sort();
    const locked=await client.query(`SELECT email FROM orientation.accounts WHERE email=ANY($1::text[])
      AND active AND NOT manager AND password_hash IS NOT NULL ORDER BY email FOR UPDATE`,[emails]);
    requireValue(locked.rowCount===emails.length,409,'Only active learners with a password can be reassigned. Refresh and retry.');
    // Serialize with pinPerson so a newly selected release cannot race a
    // repeat of the previous one. Resolve the course in a new snapshot only
    // after every account and pin lock has been acquired.
    const versions=people&&await hasVersions(client);
    if(versions)await client.query(`SELECT pg_advisory_xact_lock($1,k) FROM (
        SELECT DISTINCT hashtext(person_id::text) AS k FROM orientation.logins
        WHERE email=ANY($2::text[]) AND valid_until IS NULL ORDER BY k
      ) AS locks`,[versionLock,emails]);
    const material=versions?`SELECT a.email,coalesce(p.version,$2) AS version,
        coalesce(p.steps,$3::int) AS total,p.status
      FROM orientation.accounts a
      LEFT JOIN orientation.logins l ON l.email=a.email AND l.valid_until IS NULL
      LEFT JOIN LATERAL (${latestPin('l.person_id')}) p ON true
      WHERE a.email=ANY($1::text[])`:
      `SELECT email,$2::text AS version,$3::int AS total,NULL::text AS status
       FROM orientation.accounts WHERE email=ANY($1::text[])`;
    const valid=await client.query(`WITH material AS (${material}), eligible AS (
        SELECT m.*,coalesce(rc.cycle,1) AS cycle,coalesce(rc.activity_key,m.version) AS k
        FROM material m LEFT JOIN LATERAL
          (${latestRound(ownedBy(people,'email','m.email'),'m.version')}) rc ON true
      ) SELECT * FROM eligible e WHERE EXISTS (SELECT 1 FROM orientation.activity t
        WHERE ${ownedBy(people,'t.email','e.email')} AND t.version=e.k AND t.passed AND t.step=e.total-1)
      ORDER BY e.email`,[emails,version,total]);
    requireValue(valid.rowCount===emails.length&&valid.rows.every(r=>wanted.get(r.email)===r.k),409,
      'The selection changed or someone has an unfinished course. Refresh and reselect completed learners.');
    requireValue(!valid.rows.some(r=>r.status==='disabled')&&
      (!valid.rows.some(r=>r.status==='draft')||await disposableDatabase(client)),409,
      'A selected course is unavailable. Refresh and check the selection.');
    const records=valid.rows.map(r=>({email:r.email,version:r.version,cycle:r.cycle+1,k:r.version+':'+randomUUID()}));
    await client.query(`INSERT INTO orientation.recertifications(email,course_version,cycle,activity_key,assigned_by)
      SELECT email,version,cycle,k,$2 FROM jsonb_to_recordset($1::jsonb) AS r(email text,version text,cycle int,k text)`,
      [JSON.stringify(records),actor.email]);
    return {assigned:records.length};
  });
}
// Resolve the latest pin and its activity in bulk, including previous logins.
// The owner also needs the current person and staff status for unpinned rows.
async function currentPeople(db,version,total,withStaff){
  const staff=withStaff?`,l.person_id,EXISTS (SELECT 1 FROM orientation.active_grants g
    WHERE g.person_id=l.person_id AND g.role IN ('trainer','shift_leader','admin','owner')) AS staff`:'';
  const {rows}=await db.query(`WITH pins AS (
    SELECT l.person_id,p.version,p.steps,p.status,coalesce(rc.cycle,1) AS cycle,
      coalesce(rc.activity_key,p.version) AS k,coalesce(rc.assigned_at,p.assigned_at) AS assigned_at,
      CASE WHEN rc.cycle IS NULL THEN $1 ELSE coalesce(prev.activity_key,p.version) END AS prior_key,
      CASE WHEN rc.cycle IS NULL THEN $2::int ELSE p.steps END AS prior_steps
    FROM orientation.logins l CROSS JOIN LATERAL (${latestPin('l.person_id')}) p
    LEFT JOIN LATERAL (${latestRound(ownedBy(true,'email','l.email'),'p.version')}) rc ON true
    LEFT JOIN orientation.recertifications prev ON prev.course_version=p.version AND prev.cycle=rc.cycle-1
      AND ${ownedBy(true,'prev.email','l.email')}
    WHERE l.valid_until IS NULL
  ), activity AS (
    SELECT p.person_id,${activityStats},max(a.at) AS updated,
      min(a.at) FILTER(WHERE a.step=p.steps-1 AND a.passed) AS completed_at
    FROM pins p JOIN orientation.logins h USING(person_id)
    JOIN orientation.activity a ON a.email=h.email AND a.version=p.k
    GROUP BY p.person_id
  ), prior AS (
    SELECT h.person_id,min(a.at) AS completed_at FROM orientation.activity a
    JOIN orientation.logins h ON h.email=a.email JOIN pins p USING(person_id)
    WHERE a.version=p.prior_key AND a.step=p.prior_steps-1 AND a.passed GROUP BY h.person_id
  )
  SELECT l.email,p.k AS "cycleKey",p.cycle,p.status='disabled' AS paused,p.assigned_at,p.steps AS total,
    coalesce(a.progress,0) AS progress,coalesce(a.retries,0) AS retries,coalesce(a."missedSteps",'{}') AS "missedSteps",
    a.updated,a.completed_at,prior.completed_at AS previous_completed_at${staff}
  FROM orientation.logins l ${withStaff?'LEFT':''} JOIN pins p USING(person_id)
  LEFT JOIN activity a ON a.person_id=l.person_id LEFT JOIN prior ON prior.person_id=l.person_id
  WHERE l.valid_until IS NULL`,[version,total]);
  return new Map(rows.map(row=>[row.email,row]));
}

// An address released by a login change is not listed: its person is listed
// under the address they sign in with now, with all of their records.
export async function roster(db,version,total,{withStaff=false}={}){
  const people=await hasPeople(db);
  // Resolve historical addresses once for the entire roster. Keep the
  // unmigrated query independent of the people schema.
  const accounts=people?`(SELECT a.email,a.display_name,a.active,a.manager,a.password_hash,a.invite_hash,
      a.invite_expires,a.created_at,coalesce(p.created_at,a.created_at) AS since,
      coalesce(h.aliases,ARRAY[a.email]) AS aliases
    FROM orientation.accounts a
      LEFT JOIN orientation.logins l ON l.email=a.email AND l.valid_until IS NULL
      LEFT JOIN orientation.people p ON p.person_id=l.person_id
      LEFT JOIN (SELECT person_id,array_agg(email) AS aliases FROM orientation.logins GROUP BY person_id) h
        ON h.person_id=l.person_id
    WHERE l.person_id IS NOT NULL OR NOT EXISTS(SELECT 1 FROM orientation.logins old WHERE old.email=a.email))`
    :'orientation.accounts';
  const owned=column=>people?`${column}=ANY(acct.aliases)`:`${column}=acct.email`;
  const versions=people&&await hasVersions(db);
  const [{rows},byEmail]=await Promise.all([
    db.query(`SELECT acct.email,coalesce(acct.display_name,'') AS name,acct.active,acct.manager,
      acct.password_hash IS NOT NULL AS enrolled,coalesce(r.cycle,1) AS cycle,
      coalesce(r.activity_key,$1) AS "cycleKey",coalesce(r.assigned_at,${people?'acct.since':'acct.created_at'}) AS assigned_at,
      acct.active AND NOT acct.manager AND acct.password_hash IS NULL AND acct.invite_hash IS NULL AND
        acct.invite_expires IS NULL AND i.email IS NULL AS staged,
      $2::int AS total,false AS pinned,p.*,
      i.sent_at AS email_sent,i.requested_at AS email_requested,acct.invite_expires,
      prior.completed_at AS previous_completed_at
      FROM ${accounts} acct LEFT JOIN orientation.invitation_emails i ON i.email=acct.email
      LEFT JOIN LATERAL (SELECT activity_key,cycle,assigned_at FROM orientation.recertifications
        WHERE ${owned('email')} AND course_version=$1 ORDER BY cycle DESC LIMIT 1) r ON true
      LEFT JOIN LATERAL (SELECT ${activityStats},
        max(at) AS updated,min(at) FILTER(WHERE step=$2-1 AND passed) AS completed_at FROM orientation.activity a
        WHERE ${owned('email')} AND version=coalesce(r.activity_key,$1)) p ON true
      LEFT JOIN LATERAL (SELECT min(t.at) AS completed_at FROM orientation.activity t
        WHERE r.cycle IS NOT NULL AND ${owned('t.email')} AND t.step=$2-1 AND t.passed AND
        t.version=coalesce((SELECT activity_key FROM orientation.recertifications
          WHERE ${owned('email')} AND course_version=$1 AND cycle=r.cycle-1),$1)) prior ON true
      ORDER BY acct.created_at DESC,acct.email`,[version,total]),
    versions?currentPeople(db,version,total,withStaff):new Map()
  ]);
  for(const row of rows){
    const person=byEmail.get(row.email);
    if(person?.cycleKey)Object.assign(row,person,{pinned:true});
    else if(withStaff&&person){row.person_id=person.person_id;row.staff=person.staff}
  }
  return rows;
}
