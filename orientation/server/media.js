import {stepsReached} from './course-versions.js';
import {requireValue} from './values.js';

// How long a signed clip link works. A person whose access is revoked can keep
// playing a link they already hold for at most this long (Tim's accepted trade-off).
export const linkSeconds=300;
const unavailable=[404,'File unavailable.'];
const kinds={clip:'clip',captions:'captions',transcript:'transcript'};

// Media for a versioned course. Every request re-checks, in this order: the
// learner is pinned to the version named, the version is not disabled, the step
// exists and has media, and the learner has reached it. Only then does a clip
// get a signed link, or captions and transcripts get their bytes. A learner on
// 2026-11-16.1 has no pin, so every versioned request answers like a missing file.
export async function versionedMedia(db,email,pin,query,store,now=()=>Date.now()){
  requireValue(pin&&query.version===pin.version,...unavailable);
  requireValue(pin.status!=='disabled',409,'This course is paused. Your progress is saved.');
  const index=/^\d{1,3}$/.test(query.step||'')?Number(query.step):-1;
  const step=pin.manifest.steps[index];
  const kind=kinds[query.kind];
  requireValue(step?.clip&&kind,...unavailable);
  requireValue(kind!=='transcript'||step.transcript,...unavailable);
  requireValue(index<=await stepsReached(db,email,pin.version),403,'Finish the earlier steps first.');
  if(kind==='clip'){
    requireValue(store,503,'Video is not available yet. Use the transcript for now.');
    const expires=new Date(Math.floor(now()/1000)*1000+linkSeconds*1000).toISOString();
    return {json:{url:await store.signedUrl(step.clip.key,linkSeconds),expires,type:'video/mp4'}};
  }
  const name=step[kind].name;
  const row=(await db.query('SELECT bytes FROM orientation.course_files WHERE version=$1 AND name=$2',[pin.version,name])).rows[0];
  requireValue(row,...unavailable);
  return {bytes:Buffer.from(row.bytes),type:kind==='captions'?'text/vtt; charset=utf-8':'text/plain; charset=utf-8'};
}
