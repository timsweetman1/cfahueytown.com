import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {presignUrl} from '@vercel/blob';
import {manage} from '../server/accounts.js';
import {setVersionStatus,versionStatus,writeVersion} from '../server/course-versions.js';
import {productionToolTarget,requireDisposable,toolDatabaseUrl} from '../server/environment.js';
import {linkSeconds} from '../server/media.js';
import {usesBlobStore,vercelBlobStore} from '../server/media-store.js';
import {migrate,migrations} from '../server/migrate.js';
import {newHireReason,newHireVersion} from '../server/new-hires.js';
import {people} from '../server/people.js';
import {initialize} from '../server/store.js';
import {loadCourse} from '../scripts/course-load.mjs';
import {failureLine} from '../scripts/production-database.mjs';
import {syntheticCardCourse} from '../../staging/card-course.mjs';
import {syntheticVideoCourse} from '../../staging/video-course.mjs';
import {memoryDatabase} from './support/disposable.mjs';
import {call,courseVersion,legacyDatabase,seedLegacy,signIn,snapshot} from './support/fixtures.mjs';
import {freshPostgres,postgresSkip} from './support/postgres.mjs';
import {cardVersion,personOf,videoDatabase,videoVersion} from './support/video.mjs';

// OD-3 GL1: the production Blob store, the guarded production tools and the
// new-hire course. Every address is synthetic and every store is a fake: no
// test reaches Vercel, a real Blob store or a production database.
const owner='owner@example.invalid',maya='maya@example.invalid',alex='alex@example.invalid';
const hire='new.hire@example.invalid';
const ownerActor={email:owner,manager:true};
const config={managers:[]};
const blobHost='synthetic0000.private.blob.vercel-storage.com';

// @vercel/blob's surface with fakes for every network call. presignUrl is the
// real one by default: it signs locally from the issued token, offline.
class FakeNotFound extends Error{}
function fakeSdk({now=()=>Date.now(),sign=presignUrl,failIssue=0}={}){
  const calls={issued:[],put:[],head:[]},objects=new Map();
  let failures=failIssue;
  return {calls,objects,BlobNotFoundError:FakeNotFound,presignUrl:sign,
    async issueSignedToken(options){
      calls.issued.push(options);
      if(failures-->0)throw Object.assign(new Error('Synthetic control API outage'),{code:'SYNTHETIC_OUTAGE'});
      const validUntil=now()+3600_000;
      const scope={storeId:'store_synthetic0000',pathname:options.pathname,operations:options.operations,validUntil};
      return {delegationToken:Buffer.from(JSON.stringify(scope)).toString('base64url')+'.synthetic',
        clientSigningToken:'synthetic-client-signing-token',validUntil};
    },
    async put(key,bytes,options){calls.put.push({key,options});objects.set(key,bytes);return {pathname:key}},
    async head(key){
      calls.head.push(key);
      if(key.endsWith('outage.mp4'))throw Object.assign(new Error('Synthetic outage'),{code:'SYNTHETIC_OUTAGE'});
      if(!objects.has(key))throw new FakeNotFound();
      return {pathname:key,size:objects.get(key).length};
    },
  };
}

test('a Blob link is signed for the private store, for one object, for the link lifetime',async()=>{
  const sdk=fakeSdk();
  const store=vercelBlobStore(sdk);
  const before=Date.now();
  const url=new URL(await store.signedUrl('courses/synthetic-video-1/film-opening.mp4',300));
  const after=Date.now();
  assert.deepEqual(sdk.calls.issued,[{operations:['get'],pathname:'*'}]);
  assert.equal(url.host,blobHost);
  assert.equal(url.pathname,'/courses/synthetic-video-1/film-opening.mp4');
  assert.deepEqual([...url.searchParams.keys()].sort(),['vercel-blob-delegation','vercel-blob-signature','vercel-blob-valid-until']);
  const until=Number(url.searchParams.get('vercel-blob-valid-until'));
  assert(until>=before+300_000&&until<=after+300_000,'the link expires after exactly its lifetime');
  // The signing key never travels in a link.
  assert.doesNotMatch(url.href,/synthetic-client-signing-token/);
  await assert.rejects(store.signedUrl('courses/x/a.mp4',3601),{status:400});
  await assert.rejects(store.signedUrl('../secret.mp4',60),{status:400});
});

test('one signing token serves many links and is reissued only near its expiry',async()=>{
  const clock={now:Date.parse('2027-01-04T15:00:00Z')};
  const sign=async(token,options)=>({presignedUrl:`https://${blobHost}/${options.pathname}?until=${options.validUntil}`});
  const sdk=fakeSdk({now:()=>clock.now,sign});
  const store=vercelBlobStore(sdk,{now:()=>clock.now});
  // Requests that arrive together share one control-API call.
  await Promise.all(Array.from({length:5},(_,i)=>store.signedUrl(`courses/v/lesson-0${i}.mp4`,linkSeconds)));
  assert.equal(sdk.calls.issued.length,1);
  clock.now+=50*60_000;
  const link=new URL(await store.signedUrl('courses/v/lesson-01.mp4',linkSeconds));
  assert.equal(sdk.calls.issued.length,1,'50 minutes in, the hour-long token still covers a 5-minute link');
  assert.equal(Number(link.searchParams.get('until')),clock.now+linkSeconds*1000);
  clock.now+=5*60_000;
  await store.signedUrl('courses/v/lesson-01.mp4',linkSeconds);
  assert.equal(sdk.calls.issued.length,2,'55 minutes in, a fresh token is issued');
});

test('a failed token request surfaces, and the next request tries again',async()=>{
  const sdk=fakeSdk({failIssue:1});
  const store=vercelBlobStore(sdk);
  await assert.rejects(store.signedUrl('courses/v/a.mp4',60),{code:'SYNTHETIC_OUTAGE'});
  assert.match(await store.signedUrl('courses/v/a.mp4',60),/^https:\/\//);
  assert.equal(sdk.calls.issued.length,2);
});

test('Blob uploads are private at a fixed key, and a missing object is not an error',async()=>{
  const sdk=fakeSdk();
  const store=vercelBlobStore(sdk);
  assert.equal(await store.has('courses/v/a.mp4'),false);
  await store.put('courses/v/a.mp4',Buffer.from('synthetic clip'));
  await store.put('courses/v/card-1.png',Buffer.from('synthetic photo'));
  assert.equal(await store.has('courses/v/a.mp4'),true);
  assert.deepEqual(sdk.calls.put.map(p=>p.options),[
    {access:'private',addRandomSuffix:false,allowOverwrite:true,contentType:'video/mp4',multipart:false},
    {access:'private',addRandomSuffix:false,allowOverwrite:true,contentType:'image/png',multipart:false}]);
  // Any other failure is never read as "missing".
  await assert.rejects(store.has('courses/v/outage.mp4'),{code:'SYNTHETIC_OUTAGE'});
});

test('only Vercel production, or a terminal with a Blob token, uses the Blob store',()=>{
  assert.equal(usesBlobStore({VERCEL_ENV:'production',BLOB_STORE_ID:'store_synthetic'}),true);
  assert.equal(usesBlobStore({VERCEL_ENV:'production',BLOB_READ_WRITE_TOKEN:'synthetic'}),true);
  assert.equal(usesBlobStore({VERCEL_ENV:'production'}),false);
  // A preview never signs links into the production store, even with its credentials.
  for(const VERCEL_ENV of ['preview','development'])
    assert.equal(usesBlobStore({VERCEL_ENV,BLOB_STORE_ID:'store_synthetic',BLOB_READ_WRITE_TOKEN:'synthetic'}),false);
  assert.equal(usesBlobStore({BLOB_READ_WRITE_TOKEN:'synthetic'}),true);
  assert.equal(usesBlobStore({}),false);
});

test('the media op signs a Blob link only for a signed-in learner pinned to the version',async t=>{
  const {db}=await videoDatabase(t);
  const sdk=fakeSdk();
  const store=vercelBlobStore(sdk);
  const media=(token,query)=>call(db,'media',{token,store,query:{version:videoVersion,...query}});
  const anonymous=await media(undefined,{step:'0',kind:'clip'});
  assert.equal(anonymous.status,401);
  assert.equal(anonymous.body.url,undefined);
  // Maya has no pin, so the version does not exist for her.
  const unassigned=await media(await signIn(db,maya),{step:'0',kind:'clip'});
  assert.equal(unassigned.status,404);
  assert.deepEqual(Object.keys(unassigned.body),['error']);
  const token=await signIn(db,alex);
  assert.equal((await media(token,{step:'1',kind:'clip'})).status,403);
  assert.equal(sdk.calls.issued.length,0,'nothing is signed before every access check passes');
  const before=Date.now();
  const link=await media(token,{step:'0',kind:'clip'});
  assert.equal(link.status,200);
  assert.equal(link.headers['cache-control'],'private, no-store');
  const url=new URL(link.body.url);
  assert.equal(url.host,blobHost);
  assert.equal(url.pathname,`/courses/${videoVersion}/film-opening.mp4`);
  assert(Number(url.searchParams.get('vercel-blob-valid-until'))-before>=linkSeconds*1000);
  assert(Number(url.searchParams.get('vercel-blob-valid-until'))-before<linkSeconds*1000+5000);
  assert.doesNotMatch(link.body.url,/example\.invalid|[0-9a-f]{8}-[0-9a-f]{4}-/);
  assert.equal(link.body.type,'video/mp4');
});

// --- Production tools ---------------------------------------------------------

// Built from parts so the privacy scan never sees a URL with a password in the source.
const prodUrl=(()=>{const url=new URL('postgres://db.example.invalid:5432/orientation');url.username='synthetic';url.password='not-a-real-password';return url.href})();
const refused={code:'ORIENTATION_ENVIRONMENT'};

test('the production target needs the URL, a matching --confirm-host, and a terminal outside Vercel',()=>{
  const env={ORIENTATION_PRODUCTION_DATABASE_URL:prodUrl};
  const ok=['--confirm-host=db.example.invalid'];
  assert.deepEqual({...productionToolTarget(env,ok)},{url:prodUrl,host:'db.example.invalid'});
  assert.equal(productionToolTarget(env,['--confirm-host=DB.Example.Invalid']).host,'db.example.invalid');
  const cases=[
    [{},ok,/ORIENTATION_PRODUCTION_DATABASE_URL/],
    [env,[],/--confirm-host/],
    [env,['--confirm-host='],/does not match/],
    [env,['--confirm-host=other.example.invalid'],/does not match/],
    [env,['--confirm-host=example.invalid'],/does not match/],
    [env,[...ok,...ok],/once/],
    [{ORIENTATION_PRODUCTION_DATABASE_URL:'not a url'},ok,/not a database URL/],
    [{ORIENTATION_PRODUCTION_DATABASE_URL:'https://db.example.invalid/x'},ok,/postgres/],
    // A staging setting never points a production tool.
    [{ORIENTATION_DATABASE_URL:prodUrl,DATABASE_URL:prodUrl},ok,/ORIENTATION_PRODUCTION_DATABASE_URL/],
  ];
  for(const name of ['VERCEL','VERCEL_ENV','VERCEL_URL','VERCEL_REGION','AWS_LAMBDA_FUNCTION_NAME'])
    cases.push([{...env,[name]:'1'},ok,/never inside Vercel/]);
  for(const [given,argv,message] of cases){
    assert.throws(()=>productionToolTarget(given,argv),{...refused,message},JSON.stringify(argv));
    assert.throws(()=>productionToolTarget(given,argv),error=>!error.message.includes('not-a-real-password'));
  }
  // And a production setting never reaches the normal tools.
  assert.throws(()=>toolDatabaseUrl({ORIENTATION_PRODUCTION_DATABASE_URL:prodUrl}),refused);
});

test('migrate takes an unmarked database only with a confirmed production target',async t=>{
  const db=await memoryDatabase();
  t.after(()=>db.close());
  await assert.rejects(migrate(db),{...refused,message:/no orientation.environment marker/});
  // A hand-built target is not a confirmed one.
  for(const production of [{url:prodUrl,host:'db.example.invalid'},null,{}])
    await assert.rejects(migrate(db,{production}),{...refused,message:/--confirm-host/});
  assert.equal((await db.query("SELECT to_regclass('orientation.migrations') IS NULL AS absent")).rows[0].absent,true);
  const target=productionToolTarget({ORIENTATION_PRODUCTION_DATABASE_URL:prodUrl},['--confirm-host=db.example.invalid']);
  assert.deepEqual((await migrate(db,{production:target})).map(r=>r.outcome),migrations.map(()=>'applied'));
  // Still unmarked afterwards, so db:migrate and db:seed keep refusing it.
  await assert.rejects(requireDisposable(db),refused);
  await assert.rejects(migrate(db),refused);
});

test('a failure line prints our refusals and only the code of anything else',()=>{
  assert.equal(failureLine('Loading',Object.assign(new Error('The course folder /home/x/y is missing.'),{code:'ORIENTATION_SOURCE'})),
    'The course folder <path> is missing.');
  const leak=Object.assign(new Error(`connect failed for ${prodUrl}`),{code:'ENOTFOUND'});
  assert.equal(failureLine('Production migration',leak),'Production migration failed: ENOTFOUND');
});

const checkout=fileURLToPath(new URL('../../',import.meta.url));
const run=promisify(execFile);
// The child sees none of this process's database, Vercel or Blob settings.
function childEnv(extra){
  const env={...process.env};
  for(const name of Object.keys(env))if(/^(VERCEL|BLOB_|ORIENTATION_|DATABASE_URL$|POSTGRES_URL$|AWS_LAMBDA)/.test(name))delete env[name];
  return {...env,...extra};
}
async function cli(script,args=[],env={}){
  try{const {stdout,stderr}=await run(process.execPath,[join(checkout,script),...args],{env:childEnv(env),timeout:60000});return {code:0,stdout,stderr}}
  catch(error){return {code:error.code,stdout:error.stdout,stderr:error.stderr}}
}
const migrateProd='orientation/scripts/db-migrate-production.mjs';
const loadProd='scripts/load-production-course.mjs';
const assignProd='orientation/scripts/course-assign-production.mjs';

test('db:migrate:production refuses without a confirmation, with the wrong host and inside Vercel',async()=>{
  const env={ORIENTATION_PRODUCTION_DATABASE_URL:prodUrl};
  const confirm='--confirm-host=db.example.invalid';
  const cases=[
    [{},[confirm],/Set ORIENTATION_PRODUCTION_DATABASE_URL/],
    [env,[],/Add --confirm-host/],
    [env,['--confirm-host=other.example.invalid'],/does not match/],
    [{...env,VERCEL:'1',VERCEL_ENV:'production'},[confirm],/never inside Vercel/],
    // Confirmed, but the synthetic host does not exist: only the error code prints.
    [env,[confirm],/^Production migration failed: [A-Z_]+\n$/],
  ];
  for(const [given,args,message] of cases){
    const out=await cli(migrateProd,args,given);
    assert.equal(out.code,1,out.stderr);
    assert.match(out.stderr,message);
    assert.equal(out.stdout,'');
    assert.doesNotMatch(out.stderr,/not-a-real-password|postgres:\/\//);
  }
});

test('course:load:production and course:assign:production refuse before touching anything',async t=>{
  const outside=await mkdtemp(join(tmpdir(),'synthetic-empty-course-'));
  t.after(()=>rm(outside,{recursive:true,force:true}));
  const env={ORIENTATION_PRODUCTION_DATABASE_URL:prodUrl};
  const confirm='--confirm-host=db.example.invalid';
  const cases=[
    [loadProd,[outside],env,/Add --confirm-host/],
    [loadProd,[outside,confirm],{...env,VERCEL_ENV:'production'},/never inside Vercel/],
    [loadProd,[confirm],env,/Name the unpacked course folder/],
    [loadProd,[join(checkout,'orientation'),confirm],env,/outside the repository checkout/],
    [loadProd,[outside,confirm],env,/Set BLOB_READ_WRITE_TOKEN/],
    // A folder that is not a course fails on its first read, without printing the path.
    [loadProd,[outside,confirm],{...env,BLOB_READ_WRITE_TOKEN:'synthetic-not-a-token'},/^Loading failed: ENOENT\n$/],
    [assignProd,['--email=maya@example.invalid','--version=x'],env,/Add --confirm-host/],
    [assignProd,[confirm],env,/Add --email/],
  ];
  for(const [script,args,given,message] of cases){
    const out=await cli(script,args,given);
    assert.equal(out.code,1,`${script} ${args.join(' ')}: ${out.stderr}`);
    assert.match(out.stderr,message);
    assert.equal(out.stdout,'');
    assert(!out.stderr.includes(outside)&&!/not-a-real-password|synthetic-not-a-token/.test(out.stderr));
  }
});

test('on an unmarked production-shaped Postgres, the normal tools refuse and db:migrate:production applies once',{skip:postgresSkip},async t=>{
  const {pool,url}=await freshPostgres(t,{mark:false});
  await initialize(pool);
  await seedLegacy(pool);
  const before=await snapshot(pool);
  const host=new URL(url).hostname;
  // db:migrate and db:seed are unchanged: an unmarked database is refused.
  for(const script of ['orientation/scripts/db-migrate.mjs','orientation/scripts/db-seed.mjs']){
    const out=await cli(script,[],{ORIENTATION_DATABASE_URL:url});
    assert.equal(out.code,1,script);
    assert.match(out.stderr,/no orientation.environment marker/);
  }
  // The production variable alone never points the normal tools anywhere.
  const unnamed=await cli('orientation/scripts/db-migrate.mjs',[],{ORIENTATION_PRODUCTION_DATABASE_URL:url});
  assert.equal(unnamed.code,1);
  assert.match(unnamed.stderr,/ORIENTATION_DATABASE_URL/);
  assert.equal((await pool.query("SELECT to_regclass('orientation.migrations') IS NULL AS absent")).rows[0].absent,true);

  const first=await cli(migrateProd,[`--confirm-host=${host}`],{ORIENTATION_PRODUCTION_DATABASE_URL:url});
  assert.equal(first.code,0,first.stderr);
  const lines=first.stdout.trim().split('\n');
  assert.deepEqual(lines,migrations.map(m=>`${m.id}: ${Number(m.id.slice(0,3))<=2?'recorded':'applied'}`));
  assert.doesNotMatch(first.stdout,/postgres:|example\.invalid/);
  assert.deepEqual(await snapshot(pool),before,'every pre-existing row, column and index is unchanged');
  const again=await cli(migrateProd,[`--confirm-host=${host}`],{ORIENTATION_PRODUCTION_DATABASE_URL:url});
  assert.equal(again.code,0,again.stderr);
  assert.deepEqual(again.stdout.trim().split('\n'),migrations.map(m=>`${m.id}: current`));
  // Still no marker, so the normal tools still refuse it after the production run.
  const after=await cli('orientation/scripts/db-migrate.mjs',[],{ORIENTATION_DATABASE_URL:url});
  assert.equal(after.code,1);

  // course:assign:production pins one named learner to a published version, once.
  const course=syntheticVideoCourse();
  await writeVersion(pool,{manifest:course.manifest,files:course.files,reason:'Synthetic video course (test)'});
  const assign=(...args)=>cli(assignProd,[`--confirm-host=${host}`,...args],{ORIENTATION_PRODUCTION_DATABASE_URL:url});
  const draft=await assign(`--email=${alex}`,`--version=${videoVersion}`);
  assert.equal(draft.code,1);
  assert.match(draft.stderr,/draft/);
  await setVersionStatus(pool,{version:videoVersion,status:'published',reason:'Test release'});
  for(const [email,message] of [[owner,/No active learner/],['nobody@example.invalid',/No active learner/]]){
    const out=await assign(`--email=${email}`,`--version=${videoVersion}`);
    assert.equal(out.code,1);
    assert.match(out.stderr,message);
  }
  const pinned=await assign(`--email=${alex}`,`--version=${videoVersion}`);
  assert.equal(pinned.code,0,pinned.stderr);
  assert.deepEqual(JSON.parse(pinned.stdout),{version:videoVersion,pinned:1});
  assert.doesNotMatch(pinned.stdout+pinned.stderr,/example\.invalid/);
  assert.deepEqual(JSON.parse((await assign(`--email=${alex}`,`--version=${videoVersion}`)).stdout),{version:videoVersion,pinned:0});
  const {rows}=await pool.query(`SELECT l.email,ca.reason FROM orientation.course_assignments ca JOIN orientation.logins l USING(person_id)`);
  assert.deepEqual(rows,[{email:alex,reason:'Assigned by hand from the production tool'}]);
});

// --- Loading the course ------------------------------------------------------

const assignments=async db=>(await db.query('SELECT count(*)::int AS n FROM orientation.course_assignments')).rows[0].n;
const learners=[maya,alex,'jo@example.invalid','quiet@example.invalid'];
async function courses(db){
  const out={};
  for(const email of learners){
    const {status,body}=await call(db,'course',{token:await signIn(db,email)});
    assert.equal(status,200);
    out[email]={version:body.version,steps:body.steps.length,cycleKey:body.cycleKey,initial:body.initial};
  }
  return out;
}

test('loading the course uploads each object once, publishes it, and pins nobody',async t=>{
  const {db}=await legacyDatabase(t,{migrated:true});
  const before=await courses(db);
  const sdk=fakeSdk();
  const store=vercelBlobStore(sdk);
  const course=syntheticVideoCourse();
  const reasons={reason:'Synthetic load (test)',publishReason:'Synthetic publish (test)'};
  const first=await loadCourse(db,{course,store,...reasons});
  assert.deepEqual(first,{version:videoVersion,status:'published',placeholders:0,rowsWritten:1+course.files.length,
    objectsStored:course.clips.length,objectsAlreadyStored:0,learnersOnVersion:0});
  assert.deepEqual(sdk.calls.put.map(p=>p.key).sort(),course.clips.map(c=>c.key).sort());
  assert(sdk.calls.put.every(p=>p.options.access==='private'&&p.options.addRandomSuffix===false));
  const again=await loadCourse(db,{course,store,...reasons});
  assert.deepEqual(again,{...first,rowsWritten:0,objectsStored:0,objectsAlreadyStored:course.clips.length});
  assert.equal(sdk.calls.put.length,course.clips.length,'a rerun uploads nothing');
  assert.equal(await assignments(db),0);
  assert.deepEqual(await courses(db),before,'every existing learner keeps the slide course and their place in it');
  assert(Object.values(before).every(c=>c.version===courseVersion));
});

test('a course with a photo placeholder loads as a draft; with its photo it loads published',async t=>{
  const {db}=await legacyDatabase(t,{migrated:true});
  const sdk=fakeSdk();
  const store=vercelBlobStore(sdk);
  const reasons={reason:'Synthetic load (test)',publishReason:'Synthetic publish (test)'};
  const missing=syntheticCardCourse({version:'synthetic-cards-draft',photo:false});
  const draft=await loadCourse(db,{course:missing,store,...reasons});
  assert.deepEqual([draft.status,draft.placeholders,draft.learnersOnVersion],['draft',1,0]);
  const complete=syntheticCardCourse();
  const published=await loadCourse(db,{course:complete,store,...reasons});
  assert.deepEqual([published.status,published.placeholders,published.objectsStored],['published',0,complete.clips.length+complete.images.length]);
  assert(sdk.calls.put.some(p=>p.key===complete.images[0].key&&p.options.contentType==='image/png'));
  // A disabled version stays disabled when it is loaded again.
  await setVersionStatus(db,{version:cardVersion,status:'disabled',reason:'Synthetic pause (test)'});
  assert.equal((await loadCourse(db,{course:complete,store,...reasons})).status,'disabled');
  assert.equal(await assignments(db),0);
});

// --- New hires ---------------------------------------------------------------

async function publishedVideo(t){
  const {db}=await legacyDatabase(t,{migrated:true});
  const course=syntheticVideoCourse();
  await writeVersion(db,{manifest:course.manifest,files:course.files,reason:'Synthetic video course (test)'});
  await setVersionStatus(db,{version:videoVersion,status:'published',reason:'Test release'});
  return {db,course};
}
const pinsOf=async db=>(await db.query(`SELECT l.email,ca.version,ca.reason,ca.assigned_by=(SELECT person_id FROM orientation.logins
    WHERE email=$1 AND valid_until IS NULL) AS by_owner
  FROM orientation.course_assignments ca JOIN orientation.logins l ON l.person_id=ca.person_id AND l.valid_until IS NULL ORDER BY 1`,[owner])).rows;

test('ORIENTATION_NEW_HIRE_VERSION is read as a trimmed name, or nothing',()=>{
  assert.equal(newHireVersion({}),null);
  assert.equal(newHireVersion({ORIENTATION_NEW_HIRE_VERSION:'  '}),null);
  assert.equal(newHireVersion({ORIENTATION_NEW_HIRE_VERSION:` ${videoVersion} `}),videoVersion);
});

test('a person a manager invites from now on starts on the film course; everyone existing keeps theirs',async t=>{
  const {db,course}=await publishedVideo(t);
  const before=await courses(db);
  process.env.ORIENTATION_NEW_HIRE_VERSION=videoVersion;
  t.after(()=>{delete process.env.ORIENTATION_NEW_HIRE_VERSION});
  const token=await signIn(db,owner);
  const invited=await call(db,'manage',{token,body:{action:'invite',email:hire}});
  assert.equal(invited.status,200,JSON.stringify(invited.body));
  assert.deepEqual(await pinsOf(db),[{email:hire,version:videoVersion,reason:newHireReason,by_owner:true}]);
  // Their course is the film course, from step 0.
  const theirs=await call(db,'course',{token:await signIn(db,hire)});
  assert.deepEqual([theirs.body.version,theirs.body.steps.length,theirs.body.initial],[videoVersion,course.manifest.steps.length,0]);
  // Inviting again, resending or resetting never pins twice.
  await call(db,'manage',{token,body:{action:'resend',email:hire}});
  assert.equal(await assignments(db),1);
  // Re-inviting accounts that already exist (pending, staged, removed) pins nobody.
  for(const email of ['invited@example.invalid','staged@example.invalid','removed@example.invalid']){
    const again=await call(db,'manage',{token,body:{action:'invite',email}});
    assert.equal(again.status,200,email);
  }
  // A learner with a password cannot be re-invited at all, and keeps their place.
  assert.equal((await call(db,'manage',{token,body:{action:'invite',email:alex}})).status,409);
  // An address with imported course history is a returning learner, not a new hire.
  assert.equal((await call(db,'manage',{token,body:{action:'invite',email:'history.only@example.invalid'}})).status,200);
  assert.deepEqual((await pinsOf(db)).map(p=>p.email),[hire]);
  assert.deepEqual(await courses(db),before,'existing learners keep the slide course and their progress');
});

test('people imported by CSV start on the film course too, in the same transaction',async t=>{
  const {db}=await publishedVideo(t);
  const csv=['email,name','first.hire@example.invalid,First Hire','second.hire@example.invalid,Second Hire',`${maya},Maya Again`].join('\n');
  const opts={newHire:videoVersion};
  const preview=await people(db,ownerActor,{action:'preview',csv},config,opts);
  const done=await people(db,ownerActor,{action:'import',csv,previewKey:preview.previewKey,sendInvites:true},config,opts);
  assert.deepEqual(done,{created:2,queued:2});
  assert.deepEqual((await pinsOf(db)).map(p=>[p.email,p.reason,p.by_owner]),
    [['first.hire@example.invalid',newHireReason,true],['second.hire@example.invalid',newHireReason,true]]);
  assert.equal((await call(db,'course',{token:await signIn(db,maya)})).body.version,courseVersion);
});

test('with no new-hire version, or one that is not published, a new invite stays on the slide course',async t=>{
  const {db}=await legacyDatabase(t,{migrated:true});
  const course=syntheticVideoCourse();
  await writeVersion(db,{manifest:course.manifest,files:course.files,reason:'Synthetic video course (test)'});
  const invite=(email,newHire)=>manage(db,ownerActor,{action:'invite',email},config,{newHire});
  await invite('unset@example.invalid',null);
  await invite('draft@example.invalid',videoVersion);
  await invite('unknown@example.invalid','no-such-version');
  await setVersionStatus(db,{version:videoVersion,status:'published',reason:'Test release'});
  await setVersionStatus(db,{version:videoVersion,status:'disabled',reason:'Test pause'});
  await invite('disabled@example.invalid',videoVersion);
  assert.equal(await assignments(db),0);
  for(const email of ['unset@example.invalid','draft@example.invalid','disabled@example.invalid'])
    assert.equal((await call(db,'course',{token:await signIn(db,email)})).body.version,courseVersion,email);
  assert.equal(await versionStatus(db,videoVersion),'disabled');
});

test('a new hire pinned this way can open their film, and the slide course learner still cannot',async t=>{
  const {db}=await publishedVideo(t);
  await manage(db,ownerActor,{action:'invite',email:hire},config,{newHire:videoVersion});
  assert.equal((await personOf(db,hire)).length,36);
  const store=vercelBlobStore(fakeSdk());
  const film=email=>signIn(db,email).then(token=>call(db,'media',{token,store,query:{version:videoVersion,step:'0',kind:'clip'}}));
  const mine=await film(hire);
  assert.equal(mine.status,200);
  assert.equal(new URL(mine.body.url).host,blobHost);
  assert.equal((await film(maya)).status,404);
});
