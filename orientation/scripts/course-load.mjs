import {setVersionStatus,versionStatus,writeVersion} from '../server/course-versions.js';
import {findPlaceholders} from '../server/manifest.js';

// Uploads at a time. Enough to keep a home connection busy without one slow
// clip holding up the rest.
const uploads=4;

// Writes a built course (manifest, caption and transcript files, clips and any
// photos) into `db` and its objects into `store`. Objects already in the store
// are left as they are, so a rerun uploads nothing. The version is written as a
// draft and published only when no placeholder is left in it; a disabled
// version stays disabled. It pins nobody: who takes the version is decided by
// ORIENTATION_NEW_HIRE_VERSION for new invites, or by hand. Returns counts only.
export async function loadCourse(db,{course,store,reason,publishReason}){
  const objects=[...course.clips,...(course.images||[])];
  let stored=0,present=0,next=0;
  async function worker(){
    while(next<objects.length){
      const object=objects[next++];
      if(await store.has(object.key)){present++;continue}
      await store.put(object.key,object.bytes);
      stored++;
    }
  }
  await Promise.all(Array.from({length:Math.min(uploads,objects.length)},worker));
  const {version}=course.manifest;
  const {written}=await writeVersion(db,{manifest:course.manifest,files:course.files,reason});
  const placeholders=findPlaceholders(course.manifest).length;
  let status=await versionStatus(db,version);
  if(!placeholders&&status==='draft')status=(await setVersionStatus(db,{version,status:'published',reason:publishReason})).status;
  const {rows:[assigned]}=await db.query('SELECT count(DISTINCT person_id)::int AS n FROM orientation.course_assignments WHERE version=$1',[version]);
  return {version,status,placeholders,rowsWritten:written,objectsStored:stored,objectsAlreadyStored:present,learnersOnVersion:assigned.n};
}
