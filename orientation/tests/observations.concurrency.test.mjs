// B06 on real Postgres 16 with several connections. A holder connection locks
// the assignment row first, so the competing requests are all queued inside
// Postgres at the same moment, then released together. Everything is synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {ids} from '../../staging/synthetic-board.mjs';
import {postgresSkip} from './support/postgres.mjs';
import {count,observe,read,revOf,steps,trainingDatabase,write} from './support/training.mjs';

// Waits until `n` sessions in this database are waiting on a lock.
async function waiting(db,n){
  for(let i=0;i<400;i++){
    const {rows:[row]}=await db.query(`SELECT count(*)::int AS n FROM pg_stat_activity
      WHERE datname=current_database() AND wait_event_type='Lock'`);
    if(row.n>=n)return;
    await new Promise(resolve=>setTimeout(resolve,25));
  }
  throw new Error(`Expected ${n} sessions to be waiting on a lock.`);
}
// Runs `requests` while a holder has the assignment locked, and releases them together.
async function released(db,assignmentId,queued,requests){
  // Released here, not in t.after: the pool's own cleanup waits for every client.
  const holder=await db.connect();
  try{
    await holder.query('BEGIN');
    await holder.query('SELECT 1 FROM orientation.training_assignments WHERE id=$1 FOR UPDATE',[assignmentId]);
    const pending=requests.map(request=>request());
    await waiting(db,queued);
    await holder.query('COMMIT');
    return await Promise.all(pending);
  }finally{holder.release()}
}
const minuteAgo=()=>new Date(Date.now()-60_000).toISOString();

test('two trainers observing at once both persist exactly once, and a retried send stores nothing more (B06)',{skip:postgresSkip},async t=>{
  const {db,tokens,people,assignments}=await trainingDatabase(t,{engine:'postgres'});
  const id=assignments.shakes,step=steps.shakes[0],observedAt=minuteAgo();
  const alex={commandId:randomUUID(),observedAt,seen:'Synthetic: built it alone'};
  const jo={commandId:randomUUID(),observedAt,toRepeat:'Synthetic: one more rep on the lid'};
  // Each trainer's request is sent twice with the same command id, as a flaky phone retries.
  const results=await released(db,id,4,[
    ()=>observe(db,tokens.alex,id,step,3,alex),()=>observe(db,tokens.alex,id,step,3,alex),
    ()=>observe(db,tokens.jo,id,step,2,jo),()=>observe(db,tokens.jo,id,step,2,jo)]);
  assert.deepEqual(results.map(r=>r.status),[200,200,200,200]);
  // A replay answers with the stored result.
  assert.deepEqual(results[1].body,results[0].body);
  assert.deepEqual(results[3].body,results[2].body);
  assert.notEqual(results[0].body.observation.id,results[2].body.observation.id);
  const {rows}=await db.query(`SELECT observer,level FROM orientation.training_observations WHERE assignment_id=$1 ORDER BY level`,[id]);
  assert.deepEqual(rows,[{observer:people.jo,level:2},{observer:people.alex,level:3}]);
  assert.equal(await count(db,'commands',"op='observe'"),2);
  // Seen at the same instant, the lower level wins whichever committed first: one more rep.
  const card=(await read(db,tokens.riley,'assignment',{id})).body.assignment;
  assert.deepEqual([card.sections[0].steps[0].status,card.sections[0].steps[0].level,card.counts.again],['again',2,1]);
});

test('two moves from the same revision: one lands, the other gets 409 with what changed (B06)',{skip:postgresSkip},async t=>{
  const {db,tokens,assignments}=await trainingDatabase(t,{engine:'postgres'});
  const id=assignments.shakes,rev=await revOf(db,id);
  const to={alex:ids.lane.done,jo:ids.lane['wrap-up']};
  const [a,b]=await released(db,id,2,[
    ()=>write(db,tokens.alex,'move',{assignmentId:id,stage:to.alex,expectedRev:rev}),
    ()=>write(db,tokens.jo,'move',{assignmentId:id,stage:to.jo,expectedRev:rev})]);
  assert.deepEqual([a.status,b.status].sort(),[200,409]);
  const [won,lost]=a.status===200?[a,b]:[b,a];
  const winner=a.status===200?'Alex Trainer':'Jo Trainer';
  assert.match(lost.body.error,/Your draft is kept/);
  const {current}=lost.body;
  assert.deepEqual([current.stage,current.rev,current.since.length],[won.body.assignment.stage,rev+1,1]);
  assert.deepEqual([current.since[0].kind,current.since[0].by,current.since[0].detail.to],['move',winner,won.body.assignment.stage]);
  // Only the winner's move was written.
  assert.equal(await count(db,'training_events',"assignment_id=$1 AND kind='move'",[id]),1);
  assert.equal(await revOf(db,id),rev+1);
});

test('a move or a sign-off from a screen opened before someone else moved the card gets 409 with that move (B06)',{skip:postgresSkip},async t=>{
  const {db,tokens,assignments}=await trainingDatabase(t,{engine:'postgres'});
  const id=assignments.dayOne;
  for(const step of steps.dayOne)assert.equal((await observe(db,tokens.alex,id,step,3)).status,200);
  const opened=(await read(db,tokens.riley,'assignment',{id})).body.assignment.rev;
  assert.equal((await write(db,tokens.alex,'move',{assignmentId:id,stage:ids.lane.done,expectedRev:opened})).status,200);
  const stale=await Promise.all([
    write(db,tokens.jo,'move',{assignmentId:id,stage:ids.lane['wrap-up'],expectedRev:opened}),
    write(db,tokens.riley,'approve',{assignmentId:id,reason:'Synthetic sign-off',expectedRev:opened})]);
  // Jo is not on this assignment: Day One is Alex's. That is a 404, not a conflict.
  assert.deepEqual(stale.map(r=>r.status),[404,409]);
  assert.equal(stale[0].body.error,'Assignment not found.');
  assert.deepEqual(stale[1].body.current.since.map(e=>[e.kind,e.by,e.detail.to]),[['move','Alex Trainer',ids.lane.done]]);
  assert.equal(stale[1].body.current.approved,null);
  assert.equal(await count(db,'training_approvals','assignment_id=$1',[id]),0);
  // With the current revision, the same sign-off goes through.
  const fresh=await write(db,tokens.riley,'approve',{assignmentId:id,reason:'Synthetic sign-off',expectedRev:opened+1});
  assert.equal(fresh.status,200,fresh.body?.error);
});
