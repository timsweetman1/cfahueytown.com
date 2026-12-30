import {stepsReached} from './course-versions.js';
import {imageTypes} from './manifest.js';
import {requireValue} from './values.js';

// How long a signed clip link works. A person whose access is revoked can keep
// playing a link they already hold for at most this long (Tim's accepted trade-off).
export const linkSeconds=300;
const unavailable=[404,'File unavailable.'];
// A Set, so a query such as kind=constructor never matches an inherited property.
const kinds=new Set(['clip','captions','transcript','image']);
// Which steps carry which media: films and lessons have a clip, cards may have an image.
const carries=(step,kind)=>kind==='image'?!!step?.image:!!step?.clip&&(kind!=='transcript'||!!step.transcript);

// Media for a versioned course. Every request re-checks, in this order: the
// learner is pinned to the version named, the version is not disabled, the step
// exists and has media, and the learner has reached it. Only then does a clip or
// a card's image get a signed link, or captions and transcripts get their bytes.
// A card whose photo is still a placeholder has no image, so it answers 404. A learner on
// 2026-11-16.1 has no pin, so every versioned request answers like a missing file.
export async function versionedMedia(db,email,pin,query,store,now=()=>Date.now()){
  requireValue(pin&&query.version===pin.version,...unavailable);
  requireValue(pin.status!=='disabled',409,'This course is paused. Your progress is saved.');
  const {index,step,kind}=mediaStep(pin.manifest,query);
  requireValue(index<=await stepsReached(db,email,pin.cycleKey),403,'Finish the earlier steps first.');
  return deliverMedia(db,pin.version,step,kind,store,now);
}

// The handler checks the current manager role before resolving the publication.
// Previewing is independent of any learner's pin or recorded position.
export async function previewMedia(db,publication,query,store){
  requireValue(query.version===publication.version,...unavailable);
  const {step,kind}=mediaStep(publication.manifest,query);
  return deliverMedia(db,publication.version,step,kind,store,Date.now);
}

function mediaStep(manifest,query){
  const index=/^\d{1,3}$/.test(query.step||'')?Number(query.step):-1;
  const step=manifest.steps[index];
  const kind=kinds.has(query.kind)?query.kind:null;
  requireValue(kind&&carries(step,kind),...unavailable);
  return {index,step,kind};
}

async function deliverMedia(db,version,step,kind,store,now){
  if(kind==='clip'||kind==='image'){
    requireValue(store,503,kind==='clip'?'Video is not available yet. Use the transcript for now.':'Photos are not available yet.');
    const expires=new Date(Math.floor(now()/1000)*1000+linkSeconds*1000).toISOString();
    const key=step[kind].key;
    const type=kind==='clip'?'video/mp4':imageTypes[key.slice(key.lastIndexOf('.')+1)];
    return {json:{url:await store.signedUrl(key,linkSeconds),expires,type}};
  }
  const name=step[kind].name;
  const row=(await db.query('SELECT bytes FROM orientation.course_files WHERE version=$1 AND name=$2',[version,name])).rows[0];
  requireValue(row,...unavailable);
  return {bytes:Buffer.from(row.bytes),type:kind==='captions'?'text/vtt; charset=utf-8':'text/plain; charset=utf-8'};
}
