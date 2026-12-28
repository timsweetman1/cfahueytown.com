import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setVersionStatus} from '../server/course-versions.js';
import {call,commandId,courseVersion,signIn} from './support/fixtures.mjs';
import {postgresSkip} from './support/postgres.mjs';
import {cardDatabase,completeUpTo,videoDatabase} from './support/video.mjs';

const alex='alex@example.invalid',renamed='alex.new@example.invalid',maya='maya@example.invalid';
const legacy={email:maya,cycleKey:courseVersion};
const assign=(db,token,people)=>call(db,'people',{token,body:{action:'recertify',people}});
const progress=(db,token,body)=>call(db,'progress',{token,body:{id:commandId(),...body}});
async function graduate(db,token,manifest,cycleKey=manifest.version){
  const step=manifest.steps.length-1;
  await completeUpTo(db,token,manifest,step,cycleKey);
  const finish={id:commandId(),step,cycleKey,agreed:manifest.acknowledgments.map(()=>true)};
  const first=await progress(db,token,finish);
  assert.equal(first.status,200);
  assert.equal(first.body.signoff.receipt,finish.id);
  assert.deepEqual(first.body.signoff.acknowledgments,manifest.acknowledgments);
  assert.deepEqual((await progress(db,token,finish)).body,first.body);
  return first.body.signoff;
}

for(const [type,fixture] of [['video',videoDatabase],['card',cardDatabase]]){
  test(type+' recertification restarts all steps, locks future media and preserves every receipt across logins',async t=>{
    const {db,course:{manifest},store}=await fixture(t);
    const {version,steps}=manifest;
    const owner=await signIn(db,'owner@example.invalid');
    const token=await signIn(db,alex);
    const pinned={email:alex,cycleKey:version};
    const view=async token=>(await call(db,'course',{token})).body;
    const history=async email=>(await call(db,'people',{token:owner,body:{action:'history',email}})).body.cycles;
    const roster=async email=>(await call(db,'roster',{token:owner})).body.rows.find(r=>r.email===email);
    const first=await graduate(db,token,manifest);
    const prior=await history(alex);
    const original=prior.find(r=>r.version===version);
    assert.equal(original.receipt,first.receipt);
    assert.ok(original.missedSteps.length);
    assert.equal(original.total,steps.length);
    assert.equal((await assign(db,token,[pinned])).status,403);
    await setVersionStatus(db,{version,status:'disabled',reason:'Test pause'});
    assert.equal((await roster(alex)).paused,true);
    assert.equal((await assign(db,owner,[legacy,pinned])).status,409);
    assert.equal((await roster(maya)).cycle,1);
    await setVersionStatus(db,{version,status:'published',reason:'Test release'});
    // Stale selections reject the entire mixed batch.
    assert.equal((await assign(db,owner,[legacy,{...pinned,cycleKey:courseVersion}])).status,409);
    assert.equal((await roster(maya)).cycle,1);
    assert.equal((await assign(db,owner,[legacy,pinned])).body.assigned,2);
    assert.equal((await assign(db,owner,[legacy,pinned])).status,409);
    assert.equal((await roster(maya)).cycle,2);
    const fresh=await view(token);
    assert.deepEqual([fresh.version,fresh.cycle,fresh.initial,fresh.signoff],[version,2,0,null]);
    assert.notEqual(fresh.cycleKey,version);
    const row=await roster(alex);
    assert.deepEqual([row.cycleKey,row.cycle,row.progress,row.completed_at,row.previous_completed_at,row.missedSteps],
      [fresh.cycleKey,2,0,null,first.completed_at,[]]);
    assert.equal((await assign(db,owner,[{email:alex,cycleKey:fresh.cycleKey}])).status,409);
    for(const key of [version,undefined]){
      assert.equal((await progress(db,token,{step:0,cycleKey:key})).status,409);
    }
    assert.equal((await progress(db,token,{step:steps.length-1,cycleKey:fresh.cycleKey,
      agreed:manifest.acknowledgments.map(()=>true)})).status,409);
    assert.equal((await view(token)).initial,0);
    const media=(step,kind)=>call(db,'media',{token,store,query:{version,step:String(step),kind}});
    assert.equal((await media(0,'clip')).status,200);
    assert.equal((await media(1,'captions')).status,403);
    if(type==='card')assert.equal((await media(steps.findIndex(s=>s.kind==='card'),'image')).status,403);
    const updated=await call(db,'identity',{token:owner,body:{action:'changeLogin',email:alex,newEmail:renamed,
      reason:'Synthetic change during second attempt',commandId:commandId()}});
    assert.equal(updated.status,200);
    const current=await signIn(db,renamed);
    assert.equal((await view(current)).cycleKey,fresh.cycleKey);
    const second=await graduate(db,current,manifest,fresh.cycleKey);
    assert.notEqual(second.receipt,first.receipt);
    assert.deepEqual((await view(current)).signoff,second);
    assert.equal((await assign(db,owner,[{email:renamed,cycleKey:fresh.cycleKey}])).body.assigned,1);
    const third=await view(current);
    assert.deepEqual([third.cycle,third.initial,third.signoff],[3,0,null]);
    assert.notEqual(third.cycleKey,fresh.cycleKey);
    assert.equal((await progress(db,current,{step:0,cycleKey:fresh.cycleKey})).status,409);
    assert.equal((await roster(renamed)).previous_completed_at,second.completed_at);
    const cycles=await history(renamed);
    assert.deepEqual(cycles.slice(2),prior);
    assert.deepEqual(cycles.slice(0,2).map(r=>[r.cycle,r.total,r.progress,r.receipt]),[
      [3,steps.length,0,null],[2,steps.length,steps.length,second.receipt]]);
    const jobs=await db.query('SELECT id FROM orientation.completion_alerts WHERE email=ANY($1::text[])',[[alex,renamed]]);
    assert.deepEqual(jobs.rows.map(j=>j.id).sort(),[first.receipt,second.receipt].sort());
  });
}

test('concurrent managers assigning a mixed batch start exactly one new round per graduate',{skip:postgresSkip},async t=>{
  const {db,course:{manifest}}=await videoDatabase(t,{engine:'postgres'});
  const learner=await signIn(db,alex);
  await graduate(db,learner,manifest);
  const first=await signIn(db,'owner@example.invalid'),second=await signIn(db,'second.owner@example.invalid');
  const pinned={email:alex,cycleKey:manifest.version};
  const attempts=await Promise.all([assign(db,first,[legacy,pinned]),assign(db,second,[pinned,legacy])]);
  assert.deepEqual(attempts.map(r=>r.status).sort(),[200,409]);
  const rounds=await db.query('SELECT email,cycle FROM orientation.recertifications WHERE email=ANY($1::text[]) ORDER BY email',[[alex,maya]]);
  assert.deepEqual(rounds.rows,[{email:alex,cycle:2},{email:maya,cycle:2}]);
});
