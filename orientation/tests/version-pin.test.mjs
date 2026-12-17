import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {assignVersion,setVersionStatus,writeVersion} from '../server/course-versions.js';
import {syntheticVideoCourse} from '../../staging/video-course.mjs';
import {call,courseVersion,legacyDatabase,legacyTables,signIn,snapshot} from './support/fixtures.mjs';
import {personOf,videoDatabase,videoVersion} from './support/video.mjs';
import {postgresSkip} from './support/postgres.mjs';

// A11: course 2026-11-16.1 serves exactly as before, its rows are untouched, and
// a pinned learner stays on their version through a new release and a disable.
const maya='maya@example.invalid',alex='alex@example.invalid',jo='jo@example.invalid',quiet='quiet@example.invalid';
const engines=[['pglite',false],['postgres',postgresSkip]];
// Only the original course's rows: video-course rows are new and expected.
const legacyOnly=async db=>{
  const all=await snapshot(db);
  return Object.fromEntries(legacyTables.map(t=>[t,all[t]]));
};

for(const [engine,skip] of engines){
  test(`2026-11-16.1 answers the same before and after a video version exists (${engine})`,{skip},async t=>{
    const {db}=await legacyDatabase(t,{engine,migrated:true});
    const tokens=Object.fromEntries(await Promise.all([maya,alex,jo,quiet].map(async e=>[e,await signIn(db,e)])));
    const before={};
    for(const [email,token] of Object.entries(tokens))before[email]=(await call(db,'course',{token})).body;
    const rowsBefore=await legacyOnly(db);
    const course=syntheticVideoCourse();
    await writeVersion(db,{manifest:course.manifest,files:course.files,reason:'Synthetic video course (test)'});
    await setVersionStatus(db,{version:videoVersion,status:'published',reason:'Test release'});
    for(const [email,token] of Object.entries(tokens)){
      const after=(await call(db,'course',{token})).body;
      assert.deepEqual(after,before[email],email);
      assert.equal(after.version,courseVersion);
      assert.equal(after.steps.length,61);
    }
    // Writing a version touched no row of any table that existed at df4f00b.
    assert.deepEqual(await legacyOnly(db),rowsBefore);
  });
}

test('a pinned learner stays on their version through a new release, with no renumbering',async t=>{
  const {db,store}=await videoDatabase(t);
  const token=await signIn(db,alex);
  const first=(await call(db,'course',{token,store})).body;
  assert.equal(first.version,videoVersion);
  assert.equal(first.total,62);
  // Two steps through the video course.
  for(const step of [0,1])assert.equal((await call(db,'progress',{token,body:{step,id:randomUUID(),cycleKey:videoVersion}})).body.next,step+1);
  // A second version is written and published; Alex's pin does not move.
  const next=syntheticVideoCourse({version:'synthetic-video-2'});
  for(const clip of next.clips)await store.put(clip.key,clip.bytes);
  await writeVersion(db,{manifest:next.manifest,files:next.files,reason:'Next synthetic version'});
  await setVersionStatus(db,{version:'synthetic-video-2',status:'published',reason:'Test release'});
  const later=(await call(db,'course',{token,store})).body;
  assert.equal(later.version,videoVersion);
  assert.equal(later.initial,2);
  assert.deepEqual(later.steps,first.steps);
  // Alex's activity under 2026-11-16.1 is untouched and still resolves there.
  const legacy=(await db.query("SELECT count(*)::int AS n,max(step) AS top FROM orientation.activity WHERE email=$1 AND version=$2",[alex,courseVersion])).rows[0];
  assert.deepEqual(legacy,{n:20,top:19});
  const video=(await db.query('SELECT array_agg(step ORDER BY step) AS steps FROM orientation.activity WHERE email=$1 AND version=$2',[alex,videoVersion])).rows[0];
  assert.deepEqual(video.steps,[0,1]);
});

test('disabling a version keeps the pin and the record; it pauses and resumes at the same step',async t=>{
  const {db,store}=await videoDatabase(t);
  const token=await signIn(db,alex);
  await call(db,'progress',{token,body:{step:0,id:randomUUID(),cycleKey:videoVersion}});
  await setVersionStatus(db,{version:videoVersion,status:'disabled',reason:'Test disable'});
  const paused=(await call(db,'course',{token,store})).body;
  assert.equal(paused.version,videoVersion);
  assert.equal(paused.paused,true);
  assert.deepEqual(paused.steps,[]);
  assert.equal(paused.initial,1);
  // He is not moved back to 2026-11-16.1, and cannot record progress while paused.
  const blocked=await call(db,'progress',{token,body:{step:1,id:randomUUID(),cycleKey:videoVersion}});
  assert.equal(blocked.status,409);
  // Nobody new can be pinned to a disabled version.
  await assert.rejects(assignVersion(db,{personId:await personOf(db,jo),version:videoVersion,reason:'Test'}),{status:409});
  await setVersionStatus(db,{version:videoVersion,status:'published',reason:'Test re-enable'});
  const resumed=(await call(db,'course',{token,store})).body;
  assert.equal(resumed.initial,1);
  assert.equal(resumed.steps.length,62);
});

test('a finished video course gives one dated receipt, and a double finish records once',async t=>{
  const {db,store,course}=await videoDatabase(t);
  const token=await signIn(db,alex);
  const steps=course.manifest.steps;
  for(let i=0;i<steps.length-1;i++){
    const body={step:i,id:randomUUID(),cycleKey:videoVersion,...(steps[i].kind==='quiz'?{answer:steps[i].answer}:{})};
    assert.equal((await call(db,'progress',{token,body})).body.passed,true,'step '+i);
  }
  const finish={step:steps.length-1,id:randomUUID(),cycleKey:videoVersion,agreed:course.manifest.acknowledgments.map(()=>true)};
  const [a,b]=[await call(db,'progress',{token,body:finish}),await call(db,'progress',{token,body:finish})];
  assert.equal(a.status,200);
  assert.deepEqual(b.body,a.body);
  assert.ok(a.body.signoff.receipt);
  const alerts=(await db.query('SELECT count(*)::int AS n FROM orientation.completion_alerts WHERE email=$1 AND version=$2',[alex,videoVersion])).rows[0].n;
  assert.equal(alerts,1);
  assert.deepEqual((await call(db,'course',{token,store})).body.signoff,a.body.signoff);
});

test('a version name can never collide with the original course or its rounds',async t=>{
  const {db}=await legacyDatabase(t,{migrated:true});
  for(const name of [courseVersion,courseVersion+':x','Synthetic','a.b']){
    await assert.rejects(db.query("INSERT INTO orientation.course_versions(version,manifest,manifest_sha256,steps) VALUES ($1,'{}',repeat('0',64),1)",[name]),{code:'23514'},name);
  }
});
