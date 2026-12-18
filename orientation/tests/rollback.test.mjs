import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {loadBaseline} from './support/baseline.mjs';
import {call,courseVersion,steps as courseSteps,snapshot} from './support/fixtures.mjs';
import {trainingDatabase,read,write,observe,steps,revOf,count} from './support/training.mjs';
import {migrate} from '../server/migrate.js';
import {deliverPending} from '../../staging/mail-sink.mjs';
import {syntheticCourse} from '../../staging/synthetic.mjs';

// Restore the actual old handler in-process, never check out or deploy a build.
// The old interval performs only reads; all fixtures and writes use current code.
for(const engine of ['pglite','postgres'])test(`${engine}: rollback preserves pending sign-off, delivery and new records`,async t=>{
 const {db,tokens,assignments}=await trainingDatabase(t,{engine});
 const old=await loadBaseline(t);
 const workerKey='0123456789abcdef'.repeat(4)+'89abcdef';
 const fingerprint=createHash('sha256').update(workerKey).digest('hex');
 const saved=process.env.ORIENTATION_WORKER_FINGERPRINT;
 process.env.ORIENTATION_WORKER_FINGERPRINT=fingerprint;
 t.after(()=>saved===undefined?delete process.env.ORIENTATION_WORKER_FINGERPRINT:process.env.ORIENTATION_WORKER_FINGERPRINT=saved);
 const env={ORIENTATION_WORKER_FINGERPRINT:fingerprint};
 const agreed=syntheticCourse().assessment.acknowledgments.map(()=>true);
 const finish={step:courseSteps.length-1,cycleKey:courseVersion,agreed,id:randomUUID()};
 // A completed receipt exists before rollback; a second learner is at sign-off.
 for(const who of ['maya','alex']){
  for(let step=0;step<courseSteps.length-1;step++){
   const result=await call(db,'progress',{token:tokens[who],body:{step,id:randomUUID(),cycleKey:courseVersion,answer:courseSteps[step].answer??'A'}});
   assert.equal(result.status,200,result.body.error);assert.equal(result.body.passed,true);
  }
 }
 const receipt=await call(db,'progress',{token:tokens.maya,body:{...finish,id:randomUUID()}});
 assert.equal(receipt.status,200);assert.ok(receipt.body.signoff.receipt);
 const pending=await read(db,tokens.alex,'course');
 assert.equal(pending.body.initial,finish.step);assert.equal(pending.body.signoff,null);
 const assignmentId=assignments.shakes;
 for(const step of steps.shakes)assert.equal((await observe(db,tokens.alex,assignmentId,step,3)).status,200);
 const approval={assignmentId,expectedRev:await revOf(db,assignmentId),reason:'Synthetic rollback rehearsal',commandId:randomUUID()};
 assert.equal(await count(db,'training_approvals'),0);
 assert.equal((await write(db,tokens.maya,'threadSend',{assignmentId,body:'Synthetic rollback message'})).status,200);
 const invite=await call(db,'manage',{token:tokens.owner,body:{action:'invite',email:'rollback@example.invalid',delivery:'email'}});
 assert.equal(invite.status,200);assert.equal(invite.body.status,'queued');
 const job=(await db.query("SELECT id,sent_at FROM orientation.invitation_emails WHERE email='rollback@example.invalid'")).rows[0];
 assert.equal(job.sent_at,null);
 const images=async tables=>Object.fromEntries(await Promise.all(tables.map(async table=>[table,
  (await db.query(`SELECT to_jsonb(r)::text AS image FROM orientation.${table} r ORDER BY to_jsonb(r)::text`)).rows])));
 const newTables=['training_observations','thread_messages','notification_jobs','course_assignments','commands'];
 const newBefore=await images(newTables),legacyBefore=await snapshot(db);
 // Disable current routing: execute df4f00b's real session/course/roster/history reads.
 for(const [op,token,body] of [
  ['state',tokens.alex],['course',tokens.alex],['course',tokens.maya],['roster',tokens.owner],
  ['people',tokens.owner,{action:'history',email:'maya@example.invalid'}],
 ]){
  const result=await call(db,op,{token,body,handler:old.handle});
  assert.equal(result.status,200,`${op}: ${result.body.error}`);
  if(op==='course'&&token===tokens.alex)assert.equal(result.body.initial,finish.step);
  if(op==='course'&&token===tokens.maya)assert.deepEqual(result.body.signoff,receipt.body.signoff);
  if(op==='roster')assert.ok(result.body.rows.some(r=>r.email==='rollback@example.invalid'));
  if(op==='people')assert.ok(result.body.cycles.length>0);
 }
 assert.deepEqual(await snapshot(db),legacyBefore,'old reads did not rewrite legacy rows');
 assert.deepEqual(await images(newTables),newBefore,'new records survived old routing');
 // Restore current routing: all evidence remains readable and queued work completes once.
 const restored=await read(db,tokens.alex,'assignment',{id:assignmentId});
 assert.equal(restored.status,200);assert.equal(restored.body.assignment.observations.length,3);
 const thread=await read(db,tokens.maya,'thread',{assignmentId});
 assert.equal(thread.status,200);assert.equal(thread.body.messages.length,1);
 assert.equal(thread.body.messages[0].body,'Synthetic rollback message');
 assert.deepEqual((await read(db,tokens.maya,'course')).body.signoff,receipt.body.signoff);
 assert.equal(await deliverPending(db,{workerKey,env}),1);
 assert.equal(await deliverPending(db,{workerKey,env}),0);
 const delivered=(await db.query('SELECT outcome FROM staging.mail_sink WHERE job_id=$1',[job.id])).rows;
 assert.deepEqual(delivered,[{outcome:'delivered'}]);
 assert.ok((await db.query('SELECT sent_at FROM orientation.invitation_emails WHERE id=$1',[job.id])).rows[0].sent_at);
 const signed=await call(db,'progress',{token:tokens.alex,body:finish});
 assert.equal(signed.status,200);assert.ok(signed.body.signoff.receipt);
 for(const id of [finish.id,randomUUID()]){
  const replay=await call(db,'progress',{token:tokens.alex,body:{...finish,id}});
  assert.equal(replay.status,200);assert.deepEqual(replay.body.signoff,signed.body.signoff);
 }
 assert.equal(await count(db,'activity','email=$1 AND version=$2 AND step=$3 AND passed',['alex@example.invalid',courseVersion,finish.step]),1);
 assert.equal(await count(db,'completion_alerts','email=$1 AND version=$2',['alex@example.invalid',courseVersion]),1);
 const cleared=await write(db,tokens.riley,'approve',approval);
 assert.equal(cleared.status,200);assert.deepEqual(await write(db,tokens.riley,'approve',approval),cleared);
 assert.equal(await count(db,'training_approvals','assignment_id=$1',[assignmentId]),1);
 for(const table of ['training_observations','thread_messages'])assert.deepEqual((await images([table]))[table],newBefore[table]);
 const tables=[...newTables,'training_approvals','migrations'];
 const restoredBefore=await images(tables),legacyRestored=await snapshot(db);
 assert.ok((await migrate(db)).every(row=>row.outcome==='current'));
 assert.deepEqual(await images(tables),restoredBefore);
 assert.deepEqual(await snapshot(db),legacyRestored);
});
