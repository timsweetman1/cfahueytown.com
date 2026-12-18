import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {call,courseVersion,legacyDatabase,signIn,steps} from './support/fixtures.mjs';
import {videoDatabase,videoVersion} from './support/video.mjs';
import {postgresSkip} from './support/postgres.mjs';

const email='alex@example.invalid';
for(const [name,video,migrated] of [['original',false,false],['migrated original',false,true],['video',true,true]]){
 test(`${name}: a miss advances once, stays missed and permits a signed receipt`,async t=>{
  const {db,course}=video?await videoDatabase(t):await legacyDatabase(t,{migrated});
  const token=await signIn(db,email),owner=await signIn(db,'owner@example.invalid');
  const material=video?course.manifest.steps:steps,cycleKey=video?videoVersion:courseVersion;
  const read=async()=> (await call(db,'course',{token})).body;
  const post=body=>call(db,'progress',{token,body:{cycleKey,...body}});
  const start=await read(),first=material.findIndex((s,i)=>i>=start.initial&&s.kind==='quiz');
  const ownerRow=async()=> (await call(db,'owner',{token:owner})).body.rows.find(r=>r.email===email);
  if(video){
   // The older course already has progress. A fresh pin must start empty.
   const row=await ownerRow();
   assert.deepEqual([row.cycleKey,row.total,row.progress,row.missedSteps],[cycleKey,material.length,0,[]]);
  }
  assert.equal(start.steps[first].answer,undefined);
  assert.equal(start.steps[first].explanation,undefined);
  for(let step=start.initial;step<first;step++)assert.equal((await post({step,id:randomUUID()})).body.next,step+1);
  const answer=material[first].answer,miss={step:first,id:randomUUID(),answer:(answer+1)%3};
  assert.equal((await post({...miss,answer:-1})).status,400);
  assert.equal((await post({...miss,step:first+1})).status,409);
  const saved=await post(miss);
  assert.equal(saved.status,200);
  assert.deepEqual(saved.body,{next:first+1,passed:false,answer,explanation:'Synthetic explanation.',signoff:null});
  assert.deepEqual((await post(miss)).body,saved.body);
  assert.deepEqual((await post({...miss,answer})).body,{...saved.body,selected:miss.answer});
  assert.equal((await post({...miss,step:first+1})).status,409);
  const other=await post({...miss,id:randomUUID(),answer});
  assert.deepEqual(other.body,{...saved.body,selected:miss.answer});
  assert.equal((await read()).initial,first+1);
  const records=async()=> (await call(db,'roster',{token:owner})).body.rows.find(r=>r.email===email);
  const history=async()=> (await call(db,'people',{token:owner,body:{action:'history',email}})).body.cycles.find(r=>r.cycleKey===cycleKey);
  for(const row of [await records(),await history()]){
   assert.equal(row.progress,first+1);assert.equal(row.total,material.length);
   assert.equal(Number(row.retries),1);assert.deepEqual(row.missedSteps,[first+1]);assert.equal(row.completed_at,null);
  }
  if(migrated){
   const row=await ownerRow();
   assert.deepEqual([row.cycleKey,row.total,row.pinned,Number(row.retries)],[cycleKey,material.length,video,1]);
   assert.equal('person_id' in row||'staff' in row,false);
   assert.equal(row.progress,first+1);assert.deepEqual(row.missedSteps,[first+1]);
   const audit=(await call(db,'admin',{token:owner,query:{action:'audit'}})).body.rows.filter(r=>r.id===miss.id);
   assert.equal(audit.length,1);
   assert.deepEqual([audit[0].op,audit[0].version,audit[0].step],['checkpoint.missed',cycleKey,first+1]);
   assert.equal('response' in audit[0],false);
   assert.equal((await call(db,'admin',{token,query:{action:'audit'}})).status,403);
  }
  const last=material.length-1;
  for(let step=first+1;step<last;step++){
   const body={step,id:randomUUID(),answer:material[step].answer};
   const reply=await post(body);
   assert.equal(reply.status,200);
   assert.equal(reply.body.passed,true);assert.equal(reply.body.next,step+1);
   if(material[step].kind==='quiz'){
    assert.equal(reply.body.answer,body.answer);
    assert.deepEqual((await post(body)).body,reply.body);
   }
  }
  assert.equal((await read()).signoff,null);
  const finish={step:last,id:randomUUID(),agreed:start.ack.map(()=>true)};
  assert.equal((await post({...finish,agreed:[]})).status,400);
  const signed=await post(finish);
  assert.equal(signed.body.signoff.receipt,finish.id);
  assert.deepEqual((await read()).signoff,signed.body.signoff);
  const round=await history();
  assert.equal(round.receipt,finish.id);assert.deepEqual(round.missedSteps,[first+1]);
  assert.deepEqual((await records()).missedSteps,[first+1]);
  const {rows}=await db.query('SELECT request_id,passed,response FROM orientation.activity WHERE email=$1 AND version=$2 AND step=$3',[email,cycleKey,first]);
  assert.deepEqual(rows,[{request_id:miss.id,passed:false,response:String(miss.answer)}]);
 });
}

test('concurrent checkpoint submissions keep one grade and one step on Postgres',{skip:postgresSkip},async t=>{
 const {db}=await legacyDatabase(t,{migrated:true,engine:'postgres'});
 const token=await signIn(db,email),step=20;
 const post=answer=>call(db,'progress',{token,body:{step,answer,id:randomUUID(),cycleKey:courseVersion}});
 const results=await Promise.all([post(steps[step].answer),post((steps[step].answer+1)%3)]);
 const {rows}=await db.query('SELECT passed FROM orientation.activity WHERE email=$1 AND version=$2 AND step=$3',[email,courseVersion,step]);
 assert.equal(rows.length,1);
 for(const {status,body} of results)assert.deepEqual([status,body.next,body.passed],[200,step+1,rows[0].passed]);
});
