import assert from 'node:assert/strict';
import {test} from 'node:test';
import {syntheticVideoCourse} from '../../staging/video-course.mjs';
import {setVersionStatus,writeVersion} from '../server/course-versions.js';
import {call,legacyDatabase,signIn,snapshot} from './support/fixtures.mjs';
import {videoDatabase,videoVersion} from './support/video.mjs';

const owner='owner@example.invalid';
const get=(db,op,token,query={},store=null)=>call(db,op,{token,query,store});
function setNewHireVersion(t,value){
  const original=process.env.ORIENTATION_NEW_HIRE_VERSION;
  if(value)process.env.ORIENTATION_NEW_HIRE_VERSION=value;
  else delete process.env.ORIENTATION_NEW_HIRE_VERSION;
  t.after(()=>{
    if(original===undefined)delete process.env.ORIENTATION_NEW_HIRE_VERSION;
    else process.env.ORIENTATION_NEW_HIRE_VERSION=original;
  });
}
function readOnly(db){
  return {query(sql,args){
    assert.match(sql,/^\s*SELECT\b/i);
    return db.query(sql,args);
  }};
}

test('a manager previews all current material and answers without writing learner records',async t=>{
  setNewHireVersion(t,videoVersion);
  const {db,store,course}=await videoDatabase(t);
  await setVersionStatus(db,{version:videoVersion,status:'published',reason:'Publish for preview test'});
  const manager=await signIn(db,owner),learner=await signIn(db,'alex@example.invalid');
  const reads=readOnly(db),before=await snapshot(db);
  const query={version:videoVersion,step:'3',kind:'clip'};
  for(const [token,status] of [[undefined,401],[learner,403]]){
    assert.equal((await get(reads,'previewCourse',token)).status,status);
    assert.equal((await get(reads,'previewMedia',token,query,store)).status,status);
  }
  const preview=await get(reads,'previewCourse',manager);
  assert.equal(preview.status,200);
  const data=preview.body;
  assert.deepEqual([data.preview,data.version,data.cycleKey,data.initial,data.cycle,data.signoff],
    [true,videoVersion,'preview:'+videoVersion,0,1,null]);
  const quiz=data.steps.findIndex(step=>step.kind==='quiz');
  assert.equal(data.steps.length,course.manifest.steps.length);
  assert.equal(data.steps[quiz].answer,course.manifest.steps[quiz].answer);
  assert.equal(data.steps[quiz].explanation,course.manifest.steps[quiz].explanation);
  assert.equal(data.steps[0].clip,undefined);
  const signed=await get(reads,'previewMedia',manager,query,store);
  assert.equal(signed.status,200);
  assert.equal(signed.body.type,'video/mp4');
  const transcript=await get(reads,'previewMedia',manager,{...query,kind:'transcript'},store);
  assert.equal(transcript.status,200);
  assert.match(transcript.bytes.toString(),/Synthetic transcript/);
  assert.equal((await get(reads,'previewMedia',manager,{...query,step:'900'},store)).status,404);
  assert.equal((await get(reads,'previewMedia',manager,{...query,version:'other-course'},store)).status,404);
  assert.equal((await get(reads,'previewMedia',manager,{...query,kind:'constructor'},store)).status,404);
  assert.equal((await get(reads,'media',learner,query,store)).status,403);
  const assigned=await get(reads,'course',learner);
  assert.equal(assigned.status,200);
  assert.equal(Object.hasOwn(assigned.body.steps[quiz],'answer'),false);
  assert.deepEqual(await snapshot(db),before);

  // A previously authorized session must stop serving both content and media.
  await db.query(`INSERT INTO orientation.grant_revocations(grant_id,revoked_by,reason)
    SELECT g.id,(SELECT person_id FROM orientation.logins WHERE email='second.owner@example.invalid'),'Manager access removed'
    FROM orientation.grants g JOIN orientation.logins l USING(person_id) WHERE l.email=$1 AND g.role='owner'`,[owner]);
  assert.equal((await get(reads,'previewCourse',manager)).status,403);
  assert.equal((await get(reads,'previewMedia',manager,query,store)).status,403);
});

test('published selection, drafts, disabled courses and missing configuration resolve consistently',async t=>{
  setNewHireVersion(t,null);
  const {db}=await legacyDatabase(t,{migrated:true}),manager=await signIn(db,owner);
  const intended='2026-12-16-first-shift-shift-leader';
  const {manifest,files}=syntheticVideoCourse({version:intended});
  await writeVersion(db,{manifest,files,reason:'Synthetic intended story course'});
  const current=()=>get(db,'previewCourse',manager);
  const media=()=>get(db,'previewMedia',manager,{version:intended,step:'1',kind:'captions'});
  async function unavailable(){
    const result=await current();
    assert.equal(result.status,503);
    assert.match(result.body.error,/Stories orientation is not available yet/);
    assert.equal(result.body.steps,undefined);
    assert.equal((await media()).status,503);
  }
  await unavailable();
  await setVersionStatus(db,{version:intended,status:'published',reason:'Publish for test'});
  const published=await current();
  assert.equal(published.status,200);
  assert.equal(published.body.version,intended);
  assert.equal((await media()).status,200);
  process.env.ORIENTATION_NEW_HIRE_VERSION='unpublished-configuration';
  await unavailable();
  delete process.env.ORIENTATION_NEW_HIRE_VERSION;
  await setVersionStatus(db,{version:intended,status:'disabled',reason:'Withdraw for test'});
  await unavailable();
});

test('an unmigrated restaurant reports unpublished Stories without presenting legacy slides',async t=>{
  const {db}=await legacyDatabase(t),token=await signIn(db,owner),reads=readOnly(db);
  const result=await get(reads,'previewCourse',token);
  assert.equal(result.status,503);
  assert.match(result.body.error,/Stories orientation is not available yet/);
  assert.equal(result.body.steps,undefined);
  const personal=await get(reads,'course',token);
  assert.equal(personal.status,200);
  assert.equal(personal.body.steps[0].kind,'slide');
  assert.equal(Object.hasOwn(personal.body.steps.find(step=>step.kind==='quiz'),'answer'),false);
});
