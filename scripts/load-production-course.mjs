// npm run course:load:production -- <unpacked course folder> --confirm-host=<host>
//
// Loads the private film course into production as a course version: clips go
// to the private Vercel Blob store named by BLOB_READ_WRITE_TOKEN (objects
// already there are skipped), the manifest, captions and transcripts go to
// ORIENTATION_PRODUCTION_DATABASE_URL, and the version is published only when
// no placeholder is left in it. It pins nobody: existing learners keep the
// slide course, and new invites start on this version only once
// ORIENTATION_NEW_HIRE_VERSION names it on Vercel production.
//
// Run it from a person's terminal, never inside Vercel, with the course
// unpacked outside every checkout. It prints counts only, never course text,
// file names from the source, object keys or URLs. Rerunning it writes nothing.
import {hasVersions} from '../orientation/server/cycles.js';
import {vercelBlobStore} from '../orientation/server/media-store.js';
import {loadCourse} from '../orientation/scripts/course-load.mjs';
import {runProductionTool} from '../orientation/scripts/production-database.mjs';
import {probe,remux} from '../staging/ffmpeg.mjs';
import {buildPrivateCourse,courseSummary} from '../staging/private-course.mjs';
import {requireOutsideCheckout} from '../staging/paths.mjs';

const refuse=message=>{throw Object.assign(new Error(message),{code:'ORIENTATION_ENVIRONMENT'})};

await runProductionTool('Loading',async({connect,argv})=>{
  const sources=argv.filter(arg=>!arg.startsWith('--'));
  if(sources.length!==1)refuse('Name the unpacked course folder once.');
  const root=requireOutsideCheckout(sources[0],'The course folder');
  // Off Vercel there is no OIDC token, so the SDK signs in with this token alone.
  if(!process.env.BLOB_READ_WRITE_TOKEN)refuse('Set BLOB_READ_WRITE_TOKEN to the production Blob store\'s read-write token.');
  const started=Date.now();
  const course=await buildPrivateCourse(root,{probe,remux});
  const db=connect();
  if(!await hasVersions(db))refuse('Production has no course versions yet. Run npm run db:migrate:production first.');
  const store=vercelBlobStore(await import('@vercel/blob'));
  const loaded=await loadCourse(db,{course,store,
    reason:'Film course loaded into production',publishReason:'Film course loaded with no placeholders'});
  const {version,steps,films,lessons,questions,clips,clipSeconds,captionFiles,transcriptFiles,remuxed}=courseSummary(course);
  console.log(JSON.stringify({version,steps,films,lessons,questions,clips,clipSeconds,captionFiles,transcriptFiles,remuxed,
    ...loaded,seconds:Math.round((Date.now()-started)/100)/10}));
});
