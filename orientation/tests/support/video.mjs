import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {assignVersion,writeVersion} from '../../server/course-versions.js';
import {localObjectStore} from '../../server/object-store.js';
import {syntheticVideoCourse,videoVersion} from '../../../staging/video-course.mjs';
import {legacyDatabase} from './fixtures.mjs';

export {videoVersion};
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
