// `npm run staging:reset` (through staging/reset.sh, which stops and restarts the
// server around it): drops the staging database, creates it again marked
// `staging`, migrates, seeds, and reloads the private course when its source is
// on this machine. Staging state is disposable; this is how a checker gets a
// clean slate. It refuses any database that `npm run staging:up` did not make.
import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import pg from 'pg';
import {markNewDatabase,requireDisposable} from '../orientation/server/environment.js';
import {migrate} from '../orientation/server/migrate.js';
import {localObjectStore} from '../orientation/server/object-store.js';
import {checkout,requireOutsideCheckout} from './paths.mjs';
import {seed} from './seed.mjs';
import {databaseName,loadStagingEnv,stagingHome} from './up.mjs';

function refuse(message){throw Object.assign(new Error(message),{code:'ORIENTATION_ENVIRONMENT'})}

// Pure: the maintenance database's URL beside the staging database's, or null
// when the URL is not the shape staging:up writes. Only that shape is reset.
export function adminUrl(url){
  const marker=`/${databaseName}?`;
  return typeof url==='string'&&url.startsWith('postgresql://')&&url.split(marker).length===2
    ?url.replace(marker,'/postgres?'):null;
}

// Pure: where the unpacked private course lives. Defaults to the staging home,
// which is outside every checkout, so nothing needs configuring on the host.
export const privateCourseSource=(env,home)=>env.ORIENTATION_STAGING_PRIVATE_COURSE||join(home,'private-course');

async function withPool(url,fn){
  const pool=new pg.Pool({connectionString:url,max:1,connectionTimeoutMillis:8000});
  try{return await fn(pool)}finally{await pool.end()}
}

async function recreate(url){
  const admin=adminUrl(url);
  if(!admin)refuse('ORIENTATION_DATABASE_URL is not the database npm run staging:up made, so it is not reset.');
  // Checked on the database itself before anything is dropped.
  const kind=await withPool(url,requireDisposable);
  if(kind!=='staging')refuse('The database is not marked staging, so it is not reset.');
  await withPool(admin,async db=>{
    // FORCE ends any session still open, such as a server that was not stopped.
    await db.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
    await db.query(`CREATE DATABASE ${databaseName}`);
  });
  await withPool(url,db=>markNewDatabase(db,'staging'));
}

// The loader runs as its own process, exactly as by hand. It prints counts only.
function loadPrivateCourse(source){
  return new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[join(checkout,'scripts/load-private-course.mjs'),source],{stdio:'inherit'});
    child.on('error',reject);
    child.on('exit',code=>code===0?resolve():reject(Object.assign(new Error('The private course did not load.'),{code:'ORIENTATION_SOURCE'})));
  });
}

export async function reset(env=process.env,{log=console.log}={}){
  const started=Date.now(),seconds=()=>Math.round((Date.now()-started)/100)/10;
  await loadStagingEnv(env);
  if(env.ORIENTATION_STAGING!=='1')refuse('Reset runs only against staging.');
  const url=env.ORIENTATION_DATABASE_URL;
  await recreate(url);
  log(`Database recreated and marked staging (${seconds()} s).`);
  await withPool(url,async db=>{
    const applied=(await migrate(db)).filter(m=>m.outcome!=='current').length;
    log(`Migrations applied: ${applied} (${seconds()} s).`);
    const store=env.ORIENTATION_STAGING_OBJECTS?localObjectStore({root:requireOutsideCheckout(env.ORIENTATION_STAGING_OBJECTS,'ORIENTATION_STAGING_OBJECTS'),
      signingKey:env.ORIENTATION_STAGING_SIGNING_KEY}):null;
    const {objects,video,...rows}=await seed(db,{store,log});
    log('Seed rows written: '+Object.entries(rows).map(([name,n])=>`${name} ${typeof n==='object'&&n?JSON.stringify(n):n}`).join(', ')+` (${seconds()} s).`);
    if(video)log(`Synthetic video course: rows ${video.written}, clips ${video.clipsWritten}, learners pinned ${video.pinned}.`);
  });
  const source=requireOutsideCheckout(privateCourseSource(env,stagingHome(env)),'ORIENTATION_STAGING_PRIVATE_COURSE');
  const loaded=existsSync(join(source,'leader-build/course/revision.json'));
  if(loaded)await loadPrivateCourse(source);
  else log('No private course source on this machine, so only the synthetic courses are loaded.');
  log(`Reset finished in ${seconds()} s.`);
  return {seconds:seconds(),privateCourse:loaded};
}

if(import.meta.url===pathToFileURL(process.argv[1]).href){
  reset().catch(error=>{
    // Our own refusals are written for people. Anything else prints only its code,
    // so no path, URL or course text reaches the terminal.
    const ours=['ORIENTATION_ENVIRONMENT','ORIENTATION_SCHEMA','ORIENTATION_SOURCE'].includes(error.code);
    console.error(ours?error.message:`Reset failed: ${error.code||error.name}`);
    process.exitCode=1;
  });
}
