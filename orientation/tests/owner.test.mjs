import {recordSink} from '../server/staging.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {trainingDatabase,read,observe,steps,write,revOf} from './support/training.mjs';
import {ownerFixture} from '../e2e/owner-fixture.mjs';
for(const engine of ['pglite','postgres'])test(`${engine}: owner counts share drill predicates and recovery reports three problems`,async t=>{
 const {db,tokens,assignments}=await trainingDatabase(t,{engine});await ownerFixture(db);
 await observe(db,tokens.alex,assignments.dayOne,steps.dayOne[0],2);
 for(const who of ['alex','maya','riley'])assert.equal((await read(db,tokens[who],'owner')).status,403);
 const all=await read(db,tokens.owner,'owner');assert.equal(all.status,200);
 for(const [filter,n] of Object.entries(all.body.counts)){
  const detail=await read(db,tokens.owner,'owner',{filter});assert.equal(detail.status,200);
  assert.equal(detail.body.rows.length,n);
  assert.deepEqual(detail.body.rows.map(r=>r.email),all.body.rows.filter(r=>r.statuses.includes(filter)).map(r=>r.email));
 }
 for(const key of ['invited','progress','stalled','recert'])assert.ok(all.body.counts[key]>0,key);
 assert.ok(all.body.counts.awaiting>0);assert.ok(all.body.counts.repeat>0);
 assert.ok(all.body.recovery.expired.some(r=>r.email==='expired@example.invalid'));
 assert.ok(all.body.recovery.failed.some(r=>r.job_id==='synthetic-failed-delivery'));
 assert.ok(all.body.recovery.unassigned.some(r=>r.email==='expired@example.invalid'));
 for(const who of ['alex','jo','sam','riley','admin','owner']){
  assert.equal(all.body.recovery.unassigned.some(r=>r.email===who+'@example.invalid'),false,`${who}: staff without a station is not a learner recovery item`);
 }
 assert.equal((await db.query(`SELECT count(*)::int AS n FROM orientation.training_assignments
  WHERE person_id=(SELECT person_id FROM orientation.logins WHERE email='alex@example.invalid' AND valid_until IS NULL)`)).rows[0].n,0);
 assert.equal((await read(db,tokens.owner,'owner',{filter:'bogus'})).status,400);
 for(const [name,id] of Object.entries(assignments)){
  for(const step of steps[name])assert.equal((await observe(db,tokens.alex,id,step,3)).status,200);
  assert.equal((await write(db,tokens.riley,'approve',{assignmentId:id,expectedRev:await revOf(db,id),reason:'2026-12-17: Synthetic clearance'})).status,200);
 }
 const cleared=await read(db,tokens.owner,'owner',{filter:'cleared'});
 assert.equal(cleared.body.counts.cleared,1);assert.deepEqual(cleared.body.rows.map(r=>r.email),['maya@example.invalid']);
 assert.equal(cleared.body.counts.awaiting,0);assert.equal(cleared.body.counts.repeat,0);
 await recordSink(db,{template:'learner-invite',jobId:'synthetic-failed-delivery',audience:'learner',link:'/orientation/activate'});
 assert.equal((await read(db,tokens.owner,'owner')).body.recovery.failed.length,0);
});
