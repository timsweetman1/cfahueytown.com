import {evidence} from './cycles.js';
import {hasPeople,ownedBy} from './persons.js';
import {requireValue} from './values.js';

// Only quizzes can record a miss. A recorded answer completes that step,
// independent of the score. Receipts still require a signed finish.
export async function stepsReached(db,email,key){
  const {rows:[row]}=await db.query(`SELECT coalesce(max(step)+1,0) AS pos FROM orientation.activity
    WHERE ${ownedBy(await hasPeople(db),'email','$1')} AND version=$2`,[email,key]);
  return Number(row.pos);
}

// Both courses validate their own material and lock the account before writing.
export async function recordStep(client,email,key,total,input,{passed,response,answer,explanation}){
  const current=await stepsReached(client,email,key);
  requireValue(input.step<=current,409,'Complete the previous step first.');
  // Prefer an exact replay, including for historical questions with retries.
  // A second tab submitting a new id sees the saved grade, never a second try.
  const {rows:[prior]}=await client.query(`SELECT step,passed,response FROM orientation.activity
    WHERE ${ownedBy(await hasPeople(client),'email','$1')} AND version=$2 AND (request_id=$3 OR step=$4)
    ORDER BY (request_id=$3) DESC,at,request_id LIMIT 1`,[email,key,input.id,input.step]);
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
