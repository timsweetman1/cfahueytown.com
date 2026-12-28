import {currentPin,evidence} from './cycles.js';
import {disposableDatabase} from './environment.js';
import {hasPeople,ownedBy} from './persons.js';
import {requireValue} from './values.js';

// Only quizzes can record a miss. A recorded answer completes that step,
// independent of the score. Receipts still require a signed finish.
const position=owned=>`SELECT coalesce(max(step)+1,0) AS pos FROM orientation.activity
  WHERE ${owned} AND version=$2`;
export async function stepsReached(db,email,key){
  const {rows:[row]}=await db.query(position(ownedBy(await hasPeople(db),'email','$1')),[email,key]);
  return Number(row.pos);
}

// Both courses validate their own material and lock the account before writing.
export async function recordStep(client,email,key,total,input,{pinnedVersion=null,passed,response,answer,explanation}){
  // A fresh statement after the lock sees the winning submission. Check the
  // pin, cursor and saved grade in one snapshot, resolving login aliases once.
  const people=pinnedVersion||await hasPeople(client);
  const owned='email=ANY(aliases.emails)';
  const {rows:[row]}=await client.query(`WITH aliases AS MATERIALIZED (
      SELECT ${people?'orientation.person_emails($1)':'ARRAY[$1::text]'} AS emails)
    SELECT (${position(owned)}) AS pos,prior.*${pinnedVersion?',pin.version,pin.status,pin."cycleKey"':''}
    FROM aliases ${pinnedVersion?`CROSS JOIN (${currentPin}) pin`:''}
    LEFT JOIN LATERAL (
      SELECT step,passed,response FROM orientation.activity
      WHERE ${owned} AND version=$2 AND (request_id=$3 OR step=$4)
      ORDER BY (request_id=$3) DESC,at,request_id LIMIT 1
    ) prior ON true`,[email,key,input.id,input.step]);
  if(pinnedVersion){
    requireValue(row?.version===pinnedVersion&&row.cycleKey===key&&(input.cycleKey??pinnedVersion)===key
      &&(row.status!=='draft'||await disposableDatabase(client)),409,'Your assignment changed. Reopen orientation.');
    requireValue(row.status!=='disabled',409,'This course is paused. Your progress is saved.');
  }
  const current=row.pos;
  requireValue(input.step<=current,409,'Complete the previous step first.');
  // Prefer an exact replay, including for historical questions with retries.
  // A second tab submitting a new id sees the saved grade, never a second try.
  const prior=row.step==null?null:row;
  if(prior)requireValue(prior.step===input.step,409,'Refresh the course and retry.');
  const feedback=answer===undefined?{explanation}:{answer,explanation};
  if(input.step<current||prior){
    return {next:current,passed:prior?.passed??true,...feedback,
      ...(answer!==undefined&&prior&&prior.response!==response?{selected:Number(prior.response)}:{}),
      signoff:current===total?await evidence(client,email,key,total):null};
  }
  await client.query('INSERT INTO orientation.activity(email,version,request_id,step,passed,response) VALUES($1,$2,$3,$4,$5,$6)',
    [email,key,input.id,input.step,passed,response]);
  const next=current+1;
  if(next===total){
    await client.query(`INSERT INTO orientation.completion_alerts(id,email,version,completed_at)
      VALUES ($1,$2,$3,now()) ON CONFLICT (email,version) DO NOTHING`,[input.id,email,key]);
  }
  return {next,passed,...feedback,signoff:next===total?await evidence(client,email,key,total):null};
}
