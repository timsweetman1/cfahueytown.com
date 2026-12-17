import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {migrate} from '../server/migrate.js';
import {initialize} from '../server/store.js';
import {localObjectStore,byteRange} from '../server/object-store.js';
import {seed} from '../../staging/seed.mjs';
import {createStagingServer,handlerHeaders,landingPage,parsePublicOrigin,requireStagingEnvironment} from '../../staging/server.mjs';
import {blockOutbound,connectTarget} from '../../staging/network-guard.mjs';
import {compileConfig,redirectFor,rewriteFor} from '../../staging/routes.mjs';
import {stagingPeople,syntheticCourse} from '../../staging/synthetic.mjs';
import {requireOutsideCheckout} from '../../staging/paths.mjs';
import {memoryDatabase,markDisposable} from './support/disposable.mjs';
import {freshPostgres,postgresSkip} from './support/postgres.mjs';

const signingKey='synthetic-staging-signing-key-0123456789';
const workerKey='fedcba9876543210'.repeat(4)+'fedcba98';

// Staging ops exist only for the duration of a test that asks for them.
function stagingEnv(t,values={ORIENTATION_STAGING:'1'}){
  const saved={};
  for(const [key,value] of Object.entries(values)){saved[key]=process.env[key];process.env[key]=value}
  t.after(()=>{for(const [key,value] of Object.entries(saved))value===undefined?delete process.env[key]:process.env[key]=value});
}
async function marked(t,engine,kind='staging'){
  if(engine==='postgres'){const {pool}=await freshPostgres(t,{mark:false});await markDisposable(pool,kind);return pool}
  const db=await memoryDatabase();t.after(()=>db.close());await markDisposable(db,kind);return db;
}
function objectStore(t){
  const root=mkdtempSync(join(tmpdir(),'staging-objects-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  return localObjectStore({root,signingKey});
}
async function listen(t,options){
  const staging=createStagingServer({mailIntervalMs:0,log:()=>{},...options});
  await new Promise(done=>staging.server.listen(0,'127.0.0.1',done));
  t.after(()=>new Promise(done=>staging.server.close(done)));
  const base=`http://127.0.0.1:${staging.server.address().port}`;
  const request=(path,{cookie,body,headers={},method=body===undefined?'GET':'POST'}={})=>fetch(base+path,{method,redirect:'manual',
    headers:{...(cookie?{cookie}:{}),...(body!==undefined?{'content-type':'application/json',origin:base}:{}),...headers},
    body:body===undefined?undefined:JSON.stringify(body)});
  return {...staging,base,request};
}
async function signInAs(app,email){
  const response=await app.request('/orientation/service/stagingLogin',{body:{email}});
  assert.equal(response.status,200,email);
  return response.headers.get('set-cookie').split(';')[0];
}
// Rows in every table the seed writes, so a second run can be compared.
async function counts(db){
  const out={};
  for(const table of ['orientation.accounts','orientation.people','orientation.logins','orientation.grants','orientation.files',
    'orientation.release','staging.role_logins','staging.mail_sink'])out[table]=Number((await db.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n);
  return out;
}

for(const engine of ['pglite','postgres']){
  test(`${engine}: a fresh migrate, seed and start boots the real handler`,{skip:engine==='postgres'&&postgresSkip},async t=>{
    stagingEnv(t);
    const db=await marked(t,engine);
    await migrate(db);
    const store=objectStore(t);
    const result=await seed(db,{store,clips:false});
    assert.deepEqual({accounts:result.accounts,grants:result.grants,roles:result.roles,release:result.release},
      {accounts:7,grants:stagingPeople.filter(p=>p.grant).length,roles:7,release:1});
    // D3: the synthetic board, published (11 lanes, 3 templates, 10 checklists and 11 stations; the
    // restricted card and its 2 checklists stay drafts), and Maya's three assignments with four trainer places.
    assert.deepEqual({...result.training,templates:result.training.templates>0},{templates:true,published:35,assignments:3,staff:4});
    assert.equal(result.files,2+42*2);
    assert.equal(result.objects.captionsWritten,42);
    const app=await listen(t,{getDb:async()=>db,store});
    const landing=await app.request('/');
    assert.equal(landing.status,200);
    const page=await landing.text();
    for(const person of stagingPeople)assert(page.includes(person.email),person.email);
    // The orientation shell is served from the build, through vercel.json's rewrite.
    assert.equal((await app.request('/orientation')).headers.get('location'),'/orientation/start');
    const owner=await signInAs(app,'owner@example.invalid'),maya=await signInAs(app,'maya@example.invalid');
    const state=await (await app.request('/orientation/service/state',{cookie:owner})).json();
    assert.equal(state.user.home,'owner');
    const course=await (await app.request('/orientation/service/course',{cookie:maya})).json();
    assert.equal(course.steps.length,61);
    assert.deepEqual([course.steps.filter(s=>s.kind==='slide').length,course.steps.filter(s=>s.kind==='quiz').length,course.ack.length>0],[42,18,true]);
    assert(!JSON.stringify(course).includes('"answer"'),'The answer key stays on the server.');
    const media=await app.request('/orientation/service/media?file=slide-07.mp3',{cookie:maya,headers:{range:'bytes=0-9'}});
    assert.equal(media.status,206);
    assert.equal(media.headers.get('content-range').split('/')[0],'bytes 0-9');
  });

  test(`${engine}: seeding twice writes nothing the second time`,{skip:engine==='postgres'&&postgresSkip},async t=>{
    const db=await marked(t,engine);
    await migrate(db);
    const store=objectStore(t);
    await seed(db,{store,clips:false});
    const before=await counts(db);
    const again=await seed(db,{store,clips:false});
    assert.deepEqual({...again,objects:undefined,video:undefined},{accounts:0,grants:0,roles:0,files:0,release:0,objects:undefined,video:undefined,
      training:{templates:0,published:0,assignments:0,staff:0}});
    assert.deepEqual(again.objects,{captionsWritten:0,clipsWritten:0,clipsSkipped:true});
    assert.deepEqual(again.video,{written:0,clipsWritten:0,pinned:0});
    assert.deepEqual(await counts(db),before);
  });
}

test('two seeds racing on Postgres 16 write each row once',{skip:postgresSkip},async t=>{
  const db=await marked(t,'postgres');
  await migrate(db);
  await Promise.all([seed(db),seed(db),seed(db)]);
  const after=await counts(db);
  assert.equal(after['orientation.accounts'],7);
  assert.equal(after['orientation.grants'],5+1);
});

test('the seed refuses unmarked, test-only-wrong and unmigrated databases',async t=>{
  const bare=await memoryDatabase();t.after(()=>bare.close());
  await initialize(bare);
  await assert.rejects(seed(bare),{code:'ORIENTATION_ENVIRONMENT'});
  const unmigrated=await marked(t,'pglite');
  await initialize(unmigrated);
  await assert.rejects(seed(unmigrated),{code:'ORIENTATION_SCHEMA',message:/db:migrate/});
});

test('the seed is synthetic: every address is reserved and the course has the real shape with no course text',()=>{
  for(const person of stagingPeople)assert.match(person.email,/@example\.invalid$/);
  assert.deepEqual(new Set(stagingPeople.map(p=>p.role)),new Set(['owner','admin','shift_leader','trainer','learner']));
  assert.equal(stagingPeople.filter(p=>p.role==='trainer').length,3);
  const {slides,assessment}=syntheticCourse();
  assert.equal(slides.length,42);
  assert.equal(assessment.modules.flatMap(m=>m.questions).length,18);
  for(const text of JSON.stringify({slides,assessment}).match(/"(?:title|body|prompt)":"[^"]*"/g))assert.match(text,/Synthetic/i);
});

test('the network guard blocks every outbound connection and still allows this machine',async t=>{
  const guard=blockOutbound();
  t.after(()=>guard.restore());
  await assert.rejects(fetch('https://script.google.com/macros/s/x/exec'),error=>error.cause?.code==='STAGING_NETWORK_BLOCKED'||/fetch failed/.test(error.message));
  await new Promise(done=>{
    const request=http.get('http://192.0.2.10/',()=>assert.fail('connected'));
    request.on('error',error=>{assert.equal(error.code,'STAGING_NETWORK_BLOCKED');done()});
  });
  await new Promise(done=>net.connect(443,'198.51.100.7').on('error',error=>{assert.equal(error.code,'STAGING_NETWORK_BLOCKED');done()}));
  assert(guard.attempts.length>=3);
  assert(guard.attempts.every(a=>!['127.0.0.1','localhost'].includes(a.host)));
  // Loopback is untouched.
  const local=http.createServer((req,res)=>res.end('ok'));
  await new Promise(done=>local.listen(0,'127.0.0.1',done));
  t.after(()=>local.close());
  assert.equal(await (await fetch(`http://127.0.0.1:${local.address().port}/`)).text(),'ok');
  // The reviewer URL's server binds every interface; the guard must still let it listen.
  const wide=http.createServer((req,res)=>res.end('wide'));
  await new Promise((done,fail)=>wide.once('error',fail).listen(0,'0.0.0.0',done));
  t.after(()=>wide.close());
  assert.equal(await (await fetch(`http://127.0.0.1:${wide.address().port}/`)).text(),'wide');
  assert.deepEqual(connectTarget([{path:'/tmp/run/.s.PGSQL.5433'}]),{path:'/tmp/run/.s.PGSQL.5433'});
});

test('with a mail endpoint configured, staging sends nothing: the dispatch is blocked and the invite lands in the sink',async t=>{
  stagingEnv(t,{ORIENTATION_STAGING:'1',ORIENTATION_WORKER_FINGERPRINT:(await import('node:crypto')).createHash('sha256').update(workerKey).digest('hex')});
  const guard=blockOutbound();
  t.after(()=>guard.restore());
  const db=await marked(t,'pglite');
  await migrate(db);
  await seed(db);
  // Exactly what production holds: an Apps Script endpoint the server would POST to.
  await db.query('INSERT INTO orientation.mail_delivery VALUES (true,$1,$2)',['https://script.google.com/macros/s/'+'Y'.repeat(40)+'/exec','1'.repeat(72)]);
  const app=await listen(t,{getDb:async()=>db,workerKey});
  const owner=await signInAs(app,'owner@example.invalid');
  const invited=await app.request('/orientation/service/manage',{cookie:owner,body:{action:'invite',email:'blocked.hire@example.invalid',delivery:'email'}});
  assert.equal(invited.status,200);
  assert.equal((await invited.json()).status,'queued');
  assert.deepEqual(guard.attempts.map(a=>a.host),['script.google.com']);
  assert.equal(await app.deliverMail(),1);
  const sink=await (await app.request('/orientation/service/sink',{cookie:owner})).json();
  assert.equal(sink.entries.length,1);
  assert.equal(sink.entries[0].linkPath,'/orientation/activate#invite=[redacted]');
  // Nothing beyond the one blocked dispatch tried to leave.
  assert.equal(guard.attempts.length,1);
});

test('signed out, the reviewer URL shows only synthetic practice and every API call is refused (D07)',async t=>{
  stagingEnv(t);
  const db=await marked(t,'pglite');
  await migrate(db);
  await seed(db);
  const app=await listen(t,{getDb:async()=>db});
  const page=await (await app.request('/')).text();
  assert.match(page,/Synthetic practice only/);
  assert.doesNotMatch(page,/https?:\/\/(?!www\.w3\.org)/,'The landing page loads nothing from another site.');
  for(const email of page.match(/[\w.+-]+@[\w.-]+/g))assert.match(email,/@example\.invalid$/);
  assert.deepEqual(await (await app.request('/orientation/service/state')).json(),{user:null});
  for(const op of ['course','roster','sink','media?file=slide-01.mp3']){
    const response=await app.request('/orientation/service/'+op);
    assert([401,403].includes(response.status),op);
    const body=await response.json();
    assert.deepEqual(Object.keys(body),['error'],op);
  }
  for(const [op,body] of [['people',{action:'preview',csv:'email\n'}],['manage',{action:'invite',email:'x@example.invalid'}],
    ['grants',{action:'list'}],['progress',{step:0}]]){
    const response=await app.request('/orientation/service/'+op,{body});
    assert([401,403].includes(response.status),op);
  }
  // A cross-site page cannot sign a visitor in as a staging role.
  const forged=await app.request('/orientation/service/stagingLogin',{body:{email:'owner@example.invalid'},headers:{origin:'https://other.example.invalid'}});
  assert.equal(forged.status,403);
  assert.equal(forged.headers.get('set-cookie'),null);
});

test('role sign-in and the sink op do not exist without ORIENTATION_STAGING=1 and a staging marker',async t=>{
  const cases=[
    {name:'flag unset',env:{ORIENTATION_STAGING:undefined},kind:'staging'},
    {name:'flag set to something else',env:{ORIENTATION_STAGING:'true'},kind:'staging'},
    {name:'in production',env:{ORIENTATION_STAGING:'1',VERCEL_ENV:'production'},kind:'staging'},
    {name:'database marked test',env:{ORIENTATION_STAGING:'1'},kind:'test'},
  ];
  for(const {name,env,kind} of cases){
    await t.test(name,async t=>{
      const saved={ORIENTATION_STAGING:process.env.ORIENTATION_STAGING,VERCEL_ENV:process.env.VERCEL_ENV};
      for(const [key,value] of Object.entries(env))value===undefined?delete process.env[key]:process.env[key]=value;
      t.after(()=>{for(const [key,value] of Object.entries(saved))value===undefined?delete process.env[key]:process.env[key]=value});
      const db=await marked(t,'pglite',kind);
      await migrate(db);
      await seed(db);
      const app=await listen(t,{getDb:async()=>db});
      const login=await app.request('/orientation/service/stagingLogin',{body:{email:'owner@example.invalid'}});
      assert.equal(login.status,405);
      assert.deepEqual(await login.json(),{error:'Unsupported request.'});
      assert.equal(login.headers.get('set-cookie'),null);
      assert.equal((await app.request('/orientation/service/sink')).status,405);
    });
  }
  await t.test('with both, an unknown address still gets no session',async t=>{
    stagingEnv(t);
    const db=await marked(t,'pglite');
    await migrate(db);
    await seed(db);
    const app=await listen(t,{getDb:async()=>db});
    const response=await app.request('/orientation/service/stagingLogin',{body:{email:'someone@example.invalid'}});
    assert.equal(response.status,403);
    assert.equal(response.headers.get('set-cookie'),null);
  });
});

test('the staging server refuses to start without staging settings',()=>{
  const ok={ORIENTATION_STAGING:'1',ORIENTATION_DATABASE_URL:'postgresql://orientation@/x?host=/tmp/run'};
  assert.equal(requireStagingEnvironment(ok),null);
  for(const env of [{...ok,ORIENTATION_STAGING:undefined},{...ok,VERCEL_ENV:'production'},{...ok,DATABASE_URL:'postgres://other.example.invalid/x'},
    {...ok,POSTGRES_URL:'postgres://other.example.invalid/x'},{...ok,ORIENTATION_DATABASE_URL:undefined},
    {...ok,ORIENTATION_STAGING_WORKER_KEY:workerKey,ORIENTATION_WORKER_FINGERPRINT:'0'.repeat(64)}]){
    assert.throws(()=>requireStagingEnvironment(env),{code:'ORIENTATION_ENVIRONMENT'});
  }
  assert.throws(()=>requireOutsideCheckout(new URL('../../',import.meta.url).pathname+'staging-data','X'),{code:'ORIENTATION_ENVIRONMENT'});
});

test('the staging server applies vercel.json routes and passes only same-origin POSTs to the handler',async()=>{
  const {readFile}=await import('node:fs/promises');
  const routes=compileConfig(JSON.parse(await readFile(new URL('../../vercel.json',import.meta.url),'utf8')));
  assert.equal(redirectFor(routes,'/orientation').location,'/orientation/start');
  assert.deepEqual(rewriteFor(routes,'/orientation/service/state'),{pathname:'/api/orientation',query:{op:'state'}});
  assert.deepEqual(rewriteFor(routes,'/orientation/records'),{pathname:'/orientation-ui/index.html',query:{}});
  assert.equal(rewriteFor(routes,'/roles/team-member.html'),null);
  const proxied=handlerHeaders({host:'localhost:8787','x-forwarded-host':'review.example.invalid','x-forwarded-proto':'https',origin:'https://review.example.invalid'});
  assert.deepEqual([proxied.host,proxied.origin],['review.example.invalid','https://review.example.invalid']);
  const local=handlerHeaders({host:'localhost:8787',origin:'http://localhost:8787'});
  assert.equal(local.origin,'https://localhost:8787');
  const foreign=handlerHeaders({host:'localhost:8787',origin:'http://other.example.invalid'});
  assert.equal(foreign.origin,'http://other.example.invalid');
  // Behind a proxy that rewrites Host, only the one configured public origin is accepted.
  const publicOrigin='https://review.example.invalid';
  const rewritten=handlerHeaders({host:'8787-internal.example.invalid',origin:publicOrigin},{publicOrigin});
  assert.deepEqual([rewritten.host,rewritten.origin],['review.example.invalid','https://review.example.invalid']);
  const other=handlerHeaders({host:'8787-internal.example.invalid',origin:'https://other.example.invalid'},{publicOrigin});
  assert.notEqual(other.origin,'https://'+other.host);
  assert.equal(parsePublicOrigin(undefined),null);
  assert.equal(parsePublicOrigin(publicOrigin),publicOrigin);
  for(const bad of ['http://review.example.invalid','https://review.example.invalid/','https://review.example.invalid/x','review'])
    assert.throws(()=>parsePublicOrigin(bad),{code:'ORIENTATION_ENVIRONMENT'});
  assert.match(landingPage([{email:'a@example.invalid',label:'<b>',name:'"x"'}]),/&lt;b&gt;.*&quot;x&quot;/s);
});

test('the local object store signs links that expire after 5 minutes and serves byte ranges',async t=>{
  let clock=Date.parse('2027-01-04T15:00:00Z');
  const root=mkdtempSync(join(tmpdir(),'staging-objects-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const store=localObjectStore({root,signingKey,now:()=>clock});
  const bytes=Buffer.from(Array.from({length:1000},(_,i)=>i%256));
  assert.deepEqual((await store.put('synthetic/clips/lesson-01.mp4',bytes)).size,1000);
  const link=store.signedUrl('synthetic/clips/lesson-01.mp4');
  const url=new URL(link,'http://staging.invalid');
  assert.equal(Number(url.searchParams.get('expires')),clock/1000+300);
  const server=http.createServer((req,res)=>store.serve(req,res,new URL(req.url,'http://staging.invalid')).then(found=>{if(!found){res.statusCode=404;res.end()}}));
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>server.close());
  const base=`http://127.0.0.1:${server.address().port}`;
  const whole=await fetch(base+link);
  assert.equal(whole.status,200);
  assert.deepEqual(Buffer.from(await whole.arrayBuffer()),bytes);
  const part=await fetch(base+link,{headers:{range:'bytes=100-199'}});
  assert.equal(part.status,206);
  assert.equal(part.headers.get('content-range'),'bytes 100-199/1000');
  assert.deepEqual(Buffer.from(await part.arrayBuffer()),bytes.subarray(100,200));
  assert.equal((await fetch(base+link,{headers:{range:'bytes=-50'}})).headers.get('content-range'),'bytes 950-999/1000');
  assert.equal((await fetch(base+link,{headers:{range:'bytes=2000-'}})).status,416);
  assert.equal((await fetch(base+link,{headers:{range:'bytes=0-1,5-9'}})).status,416);
  // A link for one object never opens another, and a tampered or expired link opens nothing.
  assert.equal((await fetch(base+link.replace('lesson-01','lesson-02'))).status,403);
  assert.equal((await fetch(base+link.slice(0,-2)+'AA')).status,403);
  clock+=299*1000;
  assert.equal((await fetch(base+link)).status,200);
  clock+=1000;
  assert.equal((await fetch(base+link)).status,403);
  assert.throws(()=>store.signedUrl('../etc/passwd.mp4'),{status:400});
  assert.throws(()=>store.signedUrl('synthetic/a.mp4',0),{status:400});
  assert.throws(()=>localObjectStore({root,signingKey:'short'}));
  assert.deepEqual(byteRange(undefined,10),null);
  assert.equal(byteRange('bytes=-',10),'unsatisfiable');
});
