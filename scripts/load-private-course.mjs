// Loads the private course into staging, as a draft pinned to the seeded learner.
//
//   node scripts/load-private-course.mjs <unpacked course folder>
//
// Run it on the project computer only, after `npm run staging:up`, with the
// course unpacked outside every checkout (for example /home/user/private/source).
// It refuses a source inside this checkout, any database not marked staging,
// and production settings. It prints counts and durations only, never course
// text, file names from the source or link paths.
import {execFile} from 'node:child_process';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import pg from 'pg';
import {assignVersion,writeVersion} from '../orientation/server/course-versions.js';
import {requireDisposable,toolDatabaseUrl} from '../orientation/server/environment.js';
import {localObjectStore} from '../orientation/server/object-store.js';
import {buildPrivateCourse,courseSummary} from '../staging/private-course.mjs';
import {requireOutsideCheckout} from '../staging/paths.mjs';
import {loadStagingEnv} from '../staging/up.mjs';
import {stagingPeople} from '../staging/synthetic.mjs';

const run=promisify(execFile);
const probe=async path=>Number((await run('ffprobe',['-v','error','-show_entries','format=duration','-of','csv=p=0',path])).stdout);
// Moves the index to the front without re-encoding, so every frame stays as it was.
async function remux(path){
  const work=await mkdtemp(join(tmpdir(),'course-remux-'));
  try{
    const out=join(work,'clip.mp4');
    await run('ffmpeg',['-hide_banner','-loglevel','error','-y','-i',path,'-c','copy','-movflags','+faststart',out]);
    return await readFile(out);
  }finally{await rm(work,{recursive:true,force:true})}
}

let pool;
try{
  const source=process.argv[2];
  if(!source)throw Object.assign(new Error('Name the unpacked course folder.'),{code:'ORIENTATION_ENVIRONMENT'});
  const root=requireOutsideCheckout(source,'The course folder');
  await loadStagingEnv();
  if(process.env.ORIENTATION_STAGING!=='1')throw Object.assign(new Error('This loader runs only against staging.'),{code:'ORIENTATION_ENVIRONMENT'});
  pool=new pg.Pool({connectionString:toolDatabaseUrl(),max:1,connectionTimeoutMillis:8000});
  if(await requireDisposable(pool)!=='staging')throw Object.assign(new Error('The database is not marked staging.'),{code:'ORIENTATION_ENVIRONMENT'});
  const store=localObjectStore({root:requireOutsideCheckout(process.env.ORIENTATION_STAGING_OBJECTS,'ORIENTATION_STAGING_OBJECTS'),
    signingKey:process.env.ORIENTATION_STAGING_SIGNING_KEY});
  const started=Date.now();
  const course=await buildPrivateCourse(root,{probe,remux});
  let stored=0;
  for(const clip of course.clips){
    if(!await store.has(clip.key)){await store.put(clip.key,clip.bytes);stored++}
  }
  const written=(await writeVersion(pool,{manifest:course.manifest,files:course.files,reason:'Private course loaded into staging for owner review'})).written;
  const learner=stagingPeople.find(p=>p.role==='learner').email;
  const person=(await pool.query('SELECT person_id FROM orientation.logins WHERE email=$1 AND valid_until IS NULL',[learner])).rows[0];
  if(!person)throw Object.assign(new Error('Run npm run staging:seed first: the seeded learner is missing.'),{code:'ORIENTATION_SCHEMA'});
  const pinned=(await assignVersion(pool,{personId:person.person_id,version:course.manifest.version,reason:'Owner review in staging'})).written;
  const status=(await pool.query('SELECT status FROM orientation.course_version_status WHERE version=$1 ORDER BY id DESC LIMIT 1',[course.manifest.version])).rows[0].status;
  console.log(JSON.stringify({...courseSummary(course),status,rowsWritten:written,clipsStored:stored,learnersPinned:pinned,seconds:Math.round((Date.now()-started)/100)/10}));
}catch(error){
  // Our own refusals are written for people. Anything else prints only its code,
  // so no path, URL or course text reaches the terminal.
  const ours=['ORIENTATION_ENVIRONMENT','ORIENTATION_SCHEMA','ORIENTATION_SOURCE','ORIENTATION_MANIFEST','ORIENTATION_COURSE_VERSION'].includes(error.code);
  console.error(ours?error.message.replace(/\/[^\s]*/g,'<path>'):`Loading failed: ${error.code||error.name}`);
  process.exitCode=1;
}finally{await pool?.end()}
