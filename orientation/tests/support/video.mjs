import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {assignVersion,writeVersion} from '../../server/course-versions.js';
import {localObjectStore} from '../../server/object-store.js';
import {syntheticVideoCourse,videoVersion} from '../../../staging/video-course.mjs';
import {cardVersion,syntheticCardCourse} from '../../../staging/card-course.mjs';
import {call,legacyDatabase} from './fixtures.mjs';
import {randomUUID} from 'node:crypto';

export {cardVersion,videoVersion};
// A local signed-URL store in a temporary directory, with a clock the test controls.
export async function tempStore(t,clock={now:Date.now()}){
  const root=await mkdtemp(join(tmpdir(),'orientation-media-test-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  return localObjectStore({root,signingKey:'synthetic-test-signing-key-0123456789abcdef',now:()=>clock.now});
}
export const personOf=async(db,email)=>(await db.query(
  'SELECT person_id FROM orientation.logins WHERE email=$1 AND valid_until IS NULL',[email])).rows[0].person_id;

// A df4f00b-shaped, migrated database with the synthetic video course written
// as a draft, its clips in a temporary store, and `pinned` learners assigned to it.
export async function videoDatabase(t,{engine,pinned=['alex@example.invalid'],clock}={}){
  const {db,jo2}=await legacyDatabase(t,{engine,migrated:true});
  const store=await tempStore(t,clock);
  const course=syntheticVideoCourse();
  for(const clip of course.clips)await store.put(clip.key,clip.bytes);
  await writeVersion(db,{manifest:course.manifest,files:course.files,reason:'Synthetic video course (test)'});
  for(const email of pinned)await assignVersion(db,{personId:await personOf(db,email),version:videoVersion,reason:'Test pin'});
  return {db,jo2,store,course};
}

// The synthetic card course written as a draft, with its clips and photo in a
// temporary store and `pinned` learners assigned to it.
export async function cardDatabase(t,{engine,pinned=['alex@example.invalid'],clock,photo=true}={}){
  const {db,jo2}=await legacyDatabase(t,{engine,migrated:true});
  const store=await tempStore(t,clock);
  const course=syntheticCardCourse({photo});
  for(const object of [...course.clips,...course.images])await store.put(object.key,object.bytes);
  await writeVersion(db,{manifest:course.manifest,files:course.files,reason:'Synthetic card course (test)'});
  for(const email of pinned)await assignVersion(db,{personId:await personOf(db,email),version:cardVersion,reason:'Test pin'});
  return {db,jo2,store,course};
}

// Records every step before `step` for the signed-in learner, through the progress op.
export async function completeUpTo(db,token,manifest,step,version=manifest.version){
  for(let i=0;i<step;i++){
    const body={step:i,id:randomUUID(),cycleKey:version,...(manifest.steps[i].kind==='quiz'?{answer:0}:{})};
    const done=await call(db,'progress',{token,body});
    if(done.status!==200||done.body.next!==i+1)throw new Error(`Step ${i} was not recorded: ${done.status}`);
  }
}
