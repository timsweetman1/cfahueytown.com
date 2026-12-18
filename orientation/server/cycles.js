import {randomUUID} from 'node:crypto';
import {recheckOwner} from './access.js';
import {hasPeople,ownedBy,personSince} from './persons.js';
import {transaction} from './transaction.js';
import {digest,normalize,requireValue} from './values.js';

export const hasVersions=async db=>(await db.query("SELECT to_regclass('orientation.course_assignments') IS NOT NULL AS ready")).rows[0].ready;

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
const activityStats=`coalesce(max(step+1),0) AS progress,count(*) FILTER(WHERE NOT passed) AS retries,
  coalesce(array_agg(DISTINCT step+1 ORDER BY step+1) FILTER(WHERE NOT passed),'{}') AS "missedSteps"`;

export async function history(db,input,version,total){
  const email=normalize(input.email);
  // A released address is not a learner any more: its person is found under
  // the address they sign in with now.
  const people=await hasPeople(db),owned=ownedBy(people,'email','$1');
  // A version keeps one activity key even when a person is pinned to it again.
  const versions=people&&await hasVersions(db)?`UNION ALL (
    SELECT DISTINCT ON (ca.version) 1,ca.version,ca.assigned_at,ca.assigned_by::text,ca.version,v.steps
    FROM orientation.logins l JOIN orientation.course_assignments ca USING(person_id)
    JOIN orientation.course_versions v USING(version)
    WHERE l.email=$1 AND l.valid_until IS NULL ORDER BY ca.version,ca.id DESC)`:'';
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
    LEFT JOIN LATERAL (SELECT ${activityStats} FROM orientation.activity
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
    const valid=await client.query(`WITH eligible AS (
        SELECT a.email, coalesce(rc.cycle,1) AS cycle,coalesce(rc.activity_key,$2) AS k
        FROM orientation.accounts a LEFT JOIN LATERAL
          (SELECT cycle,activity_key FROM orientation.recertifications WHERE ${ownedBy(people,'email','a.email')} AND course_version=$2
           ORDER BY cycle DESC LIMIT 1) rc ON true WHERE a.email=ANY($1::text[])
      ) SELECT * FROM eligible e WHERE EXISTS (SELECT 1 FROM orientation.activity t
        WHERE ${ownedBy(people,'t.email','e.email')} AND t.version=e.k AND t.passed AND t.step=$3)`,[emails,version,total-1]);
    requireValue(valid.rowCount===emails.length&&valid.rows.every(r=>wanted.get(r.email)===r.k),409,
      'The selection changed or someone has an unfinished course. Refresh and reselect completed learners.');
    const records=valid.rows.map(r=>({email:r.email,cycle:r.cycle+1,k:version+':'+randomUUID()}));
    await client.query(`INSERT INTO orientation.recertifications(email,course_version,cycle,activity_key,assigned_by)
      SELECT email,$2,cycle,k,$3 FROM jsonb_to_recordset($1::jsonb) AS r(email text,cycle int,k text)`,
      [JSON.stringify(records),version,actor.email]);
    return {assigned:records.length};
  });
}
// An address released by a login change is not listed: its person is listed
// under the address they sign in with now, with all of their records.
export async function roster(db,version,total){
  const people=await hasPeople(db),owned=column=>ownedBy(people,column,'a.email');
  const pin=people&&await hasVersions(db)?`
    UNION ALL (SELECT ca.version,1,ca.assigned_at,v.steps,true FROM orientation.logins l
      JOIN orientation.course_assignments ca USING(person_id) JOIN orientation.course_versions v USING(version)
      WHERE l.email=a.email AND l.valid_until IS NULL ORDER BY ca.id DESC LIMIT 1)`:'';
  return (await db.query(`SELECT a.email,coalesce(a.display_name,'') AS name,a.active,a.manager,
    a.password_hash IS NOT NULL AS enrolled,coalesce(r.cycle,1) AS cycle,
    coalesce(r.activity_key,$1) AS "cycleKey",coalesce(r.assigned_at,${personSince(people,'a.email','a.created_at')}) AS assigned_at,
    a.active AND NOT a.manager AND a.password_hash IS NULL AND a.invite_hash IS NULL AND
      a.invite_expires IS NULL AND i.email IS NULL AS staged,
    coalesce(r.total,$2) AS total,coalesce(r.pinned,false) AS pinned,p.*,
    i.sent_at AS email_sent,i.requested_at AS email_requested,a.invite_expires,
    prior.completed_at AS previous_completed_at
    FROM orientation.accounts a LEFT JOIN orientation.invitation_emails i ON i.email=a.email
    LEFT JOIN LATERAL (SELECT activity_key,cycle,assigned_at,$2::int AS total,false AS pinned FROM orientation.recertifications
       WHERE ${owned('email')} AND course_version=$1 ${pin} ORDER BY pinned DESC,cycle DESC LIMIT 1) r ON true
    LEFT JOIN LATERAL (SELECT ${activityStats},
       max(at) AS updated,min(at) FILTER(WHERE step=coalesce(r.total,$2)-1 AND passed) AS completed_at FROM orientation.activity
       WHERE ${owned('email')} AND version=coalesce(r.activity_key,$1)) p ON true
    LEFT JOIN LATERAL (SELECT min(t.at) AS completed_at FROM orientation.activity t
       WHERE r.cycle IS NOT NULL AND ${owned('t.email')} AND t.step=$2-1 AND t.passed AND
       t.version=coalesce((SELECT activity_key FROM orientation.recertifications
         WHERE ${owned('email')} AND course_version=$1 AND cycle=r.cycle-1),$1)) prior ON true
    ${people?'WHERE NOT orientation.address_released(a.email) ':''}ORDER BY a.created_at DESC,a.email`,[version,total])).rows;
}
