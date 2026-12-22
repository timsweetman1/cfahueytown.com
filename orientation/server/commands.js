import {createHash} from 'node:crypto';
import {requireValue,validUuid} from './values.js';

// Key order never changes what a request (or an imported template) means.
export const canonical=value=>Array.isArray(value)?value.map(canonical)
  :value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])]))
  :value;
export const requestHash=(op,request)=>createHash('sha256').update(JSON.stringify([op,canonical(request)])).digest('hex');
// Two-key advisory locks, so command locks never collide with hashtext(email) locks.
const commandLock=61723093;

// Runs `fn` once per (person, command id), inside the caller's transaction. A retry
// with the same id and request returns the stored result without running again;
// the same id with a different request is refused. The result is round-tripped
// through JSON before it is stored, so a first answer and its replay are equal.
export async function command(client,{personId,commandId,op,request},fn){
  requireValue(validUuid(commandId),400,'Refresh the page and try again.');
  await client.query('SELECT pg_advisory_xact_lock($1,hashtext($2))',[commandLock,personId+':'+commandId]);
  const hash=requestHash(op,request);
  const prior=(await client.query('SELECT op,request_hash,result FROM orientation.commands WHERE person_id=$1 AND command_id=$2',
    [personId,commandId])).rows[0];
  if(prior){
    requireValue(prior.op===op&&prior.request_hash===hash,409,'This request was already used for something else. Refresh the page and try again.');
    return prior.result;
  }
  const result=JSON.parse(JSON.stringify(await fn()));
  await client.query('INSERT INTO orientation.commands(person_id,command_id,op,request_hash,result) VALUES ($1,$2,$3,$4,$5)',
    [personId,commandId,op,hash,JSON.stringify(result)]);
  return result;
}

const stale='Someone changed this since you opened it. Your draft is kept. Review what changed and try again.';
// Optimistic concurrency for rows that carry a `rev`. `update(expectedRev)` runs an
// UPDATE that matches only `rev = expectedRev` and returns the new row. When it
// matches nothing, `current()` reads what is there now and the caller gets a 409
// carrying it, so the client can show what changed without losing the draft.
export async function updateAtRev(expectedRev,update,current){
  requireValue(Number.isInteger(expectedRev)&&expectedRev>=0,400,'Refresh the page and try again.');
  const result=await update(expectedRev);
  if(result.rowCount===1)return result.rows[0];
  const now=await current();
  requireValue(now,404,'This item no longer exists.');
  const error=new Error(stale);
  error.status=409;
  error.detail={current:now};
  throw error;
}
