import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {call,signIn} from './support/fixtures.mjs';
import {videoDatabase,videoVersion} from './support/video.mjs';

test('concurrent video finishes with distinct request IDs write one receipt and event (Postgres)',async t=>{
 const {db,course}=await videoDatabase(t,{engine:'postgres'});
 const email='alex@example.invalid',token=await signIn(db,email);
 const steps=course.manifest.steps;
 for(let step=0;step<steps.length-1;step++){
  const result=await call(db,'progress',{token,body:{step,id:randomUUID(),cycleKey:videoVersion,answer:steps[step].answer}});
  assert.equal(result.status,200);
 }
 const body={step:steps.length-1,cycleKey:videoVersion,agreed:course.manifest.acknowledgments.map(()=>true)};
 const replies=await Promise.all([0,1].map(()=>call(db,'progress',{token,body:{...body,id:randomUUID()}})));
 for(const reply of replies)assert.equal(reply.status,200);
 assert.deepEqual(replies[0].body.signoff,replies[1].body.signoff);
 assert.ok(Date.parse(replies[0].body.signoff.completed_at));
 const {rows:[counts]}=await db.query(`SELECT
  (SELECT count(*)::int FROM orientation.activity WHERE email=$1 AND version=$2 AND step=$3 AND passed) AS receipts,
  (SELECT count(*)::int FROM orientation.completion_alerts WHERE email=$1 AND version=$2) AS events`,[email,videoVersion,steps.length-1]);
 assert.deepEqual(counts,{receipts:1,events:1});
});
