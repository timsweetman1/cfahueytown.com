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
      {accounts:stagingPeople.length,grants:stagingPeople.filter(p=>p.grant).length,roles:stagingPeople.length,release:1});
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
  assert.equal(after['orientation.accounts'],stagingPeople.length);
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

// Reviewer gate requests use a browser form, never JSON or a URL containing the secret.
const reviewPasscode='test-pass-1234';
function unlock(app,passcode=reviewPasscode,options={}){
  return fetch(app.base+'/staging/unlock',{method:'POST',redirect:'manual',
    headers:{'content-type':'application/x-www-form-urlencoded',origin:app.base,...options.headers},
    body:new URLSearchParams({passcode})});
}
test('reviewer gate blocks landing, assets, API and signed media before any data is served',async t=>{
  const store=objectStore(t);
  await store.put('synthetic/private.mp4',Buffer.from('synthetic private media'));
  const app=await listen(t,{reviewPasscode,store,getDb:()=>assert.fail('Locked requests must not query the database')});
  for(const path of ['/','/index.html','/staging','/staging/']){
    const response=await app.request(path);
    assert.equal(response.status,200);
    const body=await response.text();
    assert.match(body,/type="password"/);
    assert.match(body,/action="\/staging\/unlock"/);
    assert.doesNotMatch(body,/data-email|Sign in as|<script|\bon\w+=/);
    for(const person of stagingPeople)assert(!body.includes(person.email));
    assert.equal(response.headers.get('cache-control'),'private, no-store');
    assert.equal(response.headers.get('x-robots-tag'),'noindex, nofollow');
    assert.equal(response.headers.get('referrer-policy'),'same-origin');assert.match(body,/<meta name="referrer" content="same-origin">/);
    assert.match(response.headers.get('content-security-policy'),/default-src 'self'/);
  }
  for(const [path,options] of [['/staging/landing.js',{}],['/orientation/service/stagingLogin',{body:{email:'maya@example.invalid'}}],
    ['/api/orientation?op=state',{}],[store.signedUrl('synthetic/private.mp4'),{}],['/logo-transparent.png',{}],['/orientation',{}]]){
    const response=await app.request(path,options);
    assert.equal(response.status,401);assert.equal(await response.text(),'Reviewer passcode required.');
  }
  for(const path of ['/api/orientation?op=state','/staging/landing.js',store.signedUrl('synthetic/private.mp4')]){
    const response=await app.request(path,{headers:{accept:'text/html','sec-fetch-mode':'navigate'}});
    assert.equal(response.status,401);assert.equal(await response.text(),'Reviewer passcode required.');
  }
  const navigation=await app.request('/orientation/start',{headers:{accept:'text/html'}});
  assert.equal(navigation.status,200);assert.match(await navigation.text(),/Reviewer passcode/);
  const head=await app.request('/',{method:'HEAD'});
  assert.equal(head.status,200);assert.equal(await head.text(),'');
  assert.equal((await app.request('/staging/landing.css')).status,200);
});

test('reviewer unlock rejects wrong passcodes and unlocks role selection and stagingLogin',async t=>{
  stagingEnv(t);
  const db=await marked(t,'pglite');await migrate(db);await seed(db);
  const app=await listen(t,{reviewPasscode,getDb:async()=>db});
  const wrong=await unlock(app,'wrong-synthetic');
  assert.equal(wrong.status,200);assert.equal(wrong.headers.get('set-cookie'),null);
  assert.match(await wrong.text(),/That passcode didn't work\./);
  const right=await unlock(app);
  assert.equal(right.status,200);assert.equal(right.headers.get('location'),null);assert.match(await right.clone().text(),/http-equiv="refresh" content="0;url=\/"/);
  const header=right.headers.get('set-cookie');
  for(const flag of ['HttpOnly','Path=/','SameSite=Lax','Max-Age=43200'])assert(header.includes(flag));
  assert(!header.includes('Secure'));assert(!header.includes(reviewPasscode));
  const cookie=header.split(';')[0];
  const page=await app.request('/',{cookie});
  assert.equal(page.status,200);assert.match(await page.text(),/maya@example.invalid/);
  const login=await app.request('/orientation/service/stagingLogin',{cookie,body:{email:'maya@example.invalid'}});
  assert.equal(login.status,200);assert(login.headers.get('set-cookie'));
});

test('reviewer cookies reject forgery, tampering, expiration and a rotated passcode',async t=>{
  const {createHmac}=await import('node:crypto');
  const app=await listen(t,{reviewPasscode,getDb:()=>assert.fail('Invalid cookie reached database')});
  const right=await unlock(app);const cookie=right.headers.get('set-cookie').split(';')[0];
  const expiry=String(Math.floor(Date.now()/1000)-1);
  const expired='staging_review='+expiry+'.'+createHmac('sha256',reviewPasscode).update(expiry).digest('hex');
  for(const value of ['staging_review=forged',cookie.slice(0,-1)+(cookie.endsWith('0')?'1':'0'),expired]){
    assert.doesNotMatch(await (await app.request('/',{cookie:value})).text(),/data-email/);
  }
  const rotated=await listen(t,{reviewPasscode:'other-test-1234',getDb:()=>assert.fail('Old cookie reached database')});
  assert.doesNotMatch(await (await rotated.request('/',{cookie})).text(),/data-email/);
});

test('reviewer unlock refuses cross-origin forms, bounds the body and secures public cookies',async t=>{
  const publicOrigin='https://review.example.invalid';
  const app=await listen(t,{reviewPasscode,publicOrigin,getDb:()=>assert.fail('No database needed')});
  const cross=await unlock(app,reviewPasscode,{headers:{origin:'https://other.example.invalid'}});
  assert.equal(cross.status,403);assert.equal(cross.headers.get('set-cookie'),null);
  const spoofed=await unlock(app,reviewPasscode,{headers:{origin:'https://other.example.invalid','x-forwarded-host':'other.example.invalid','x-forwarded-proto':'https'}});
  assert.equal(spoofed.status,403);
  assert.equal((await unlock(app,'x'.repeat(1025))).status,413);
  const chunked=await new Promise((resolve,reject)=>{
    const request=http.request(app.base+'/staging/unlock',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'}},response=>{
      response.resume();response.on('end',()=>resolve(response.statusCode));
    });
    request.on('error',reject);request.write('passcode=');request.end('x'.repeat(1025));
  });
  assert.equal(chunked,413);
  const right=await unlock(app,reviewPasscode,{headers:{origin:publicOrigin}});
  assert.equal(right.status,200);assert.match(right.headers.get('set-cookie'),/; Secure/);
});

test('reviewer start check refuses exposed servers without a strong passcode',async()=>{
  const {requireReviewPasscode}=await import('../../staging/server.mjs');
  for(const env of [{ORIENTATION_STAGING_PUBLIC_ORIGIN:'https://review.example.invalid'},{HOST:'0.0.0.0'},{HOST:'::'},
    {HOST:'0.0.0.0',ORIENTATION_STAGING_REVIEW_PASSCODE:'short'}]){
    assert.throws(()=>requireReviewPasscode(env),{code:'ORIENTATION_ENVIRONMENT',message:/npm run staging:up/});
  }
  for(const HOST of ['127.0.0.1','127.2.3.4','localhost','::1'])assert.equal(requireReviewPasscode({HOST}),null);
  assert.equal(requireReviewPasscode({}),null);
  assert(requireReviewPasscode({HOST:'0.0.0.0',ORIENTATION_STAGING_REVIEW_PASSCODE:reviewPasscode})===reviewPasscode);
});

test('staging env writer generates and preserves a private reviewer passcode',async t=>{
  const {ensureEnvFile}=await import('../../staging/up.mjs');
  const {stat,chmod,readFile}=await import('node:fs/promises');
  const root=mkdtempSync(join(tmpdir(),'review-env-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const file=join(root,'staging.env'),values={url:'postgresql://orientation@/synthetic?host=/tmp/synthetic',objects:join(root,'objects')};
  const first=await ensureEnvFile(file,values);
  // Boolean assertions ensure even a failure cannot print generated secrets.
  const secret=first.ORIENTATION_STAGING_REVIEW_PASSCODE;
  assert(typeof secret==='string'&&/^[a-z0-9]{4}(?:-[a-z0-9]{4}){2}$/.test(secret),'Generated passcode has the required format');
  assert.equal((await stat(file)).mode&0o777,0o600);
  assert((await readFile(file,'utf8')).includes('ORIENTATION_STAGING_REVIEW_PASSCODE='+secret),'Passcode is persisted');
  await chmod(file,0o644);
  const second=await ensureEnvFile(file,values);
  assert(second.ORIENTATION_STAGING_REVIEW_PASSCODE===secret,'Rerun preserves the passcode');
  assert.equal((await stat(file)).mode&0o777,0o600);
});

test('reviewer unlock locks process-wide after ten failures and resets after ten minutes',async t=>{
  // Isolate this window from earlier wrong-passcode tests, without waiting in real time.
  let now=Date.now()+11*60*1000;
  t.mock.method(Date,'now',()=>now);
  const logs=[];
  const app=await listen(t,{reviewPasscode,log:(...args)=>logs.push(args),getDb:()=>assert.fail('No database needed')});
  for(let i=0;i<10;i++)assert.match(await (await unlock(app,'wrong-synthetic')).text(),/That passcode didn't work\./);
  const locked=await unlock(app);
  assert.equal(locked.status,429);assert.equal(locked.headers.get('set-cookie'),null);
  assert.deepEqual(logs,[['Staging unlock locked']]);
  const other=await listen(t,{reviewPasscode,getDb:()=>assert.fail('No database needed')});
  assert.equal((await unlock(other)).status,429);
  now+=10*60*1000;
  assert.equal((await unlock(app)).status,200);
});

test('gzip and revalidation are limited to the right representations',async t=>{
  const {mkdir,writeFile}=await import('node:fs/promises');
  const root=mkdtempSync(join(tmpdir(),'orientation-static-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const dir=join(root,'orientation-ui','assets');
  await mkdir(dir,{recursive:true});
  const text='/* Synthetic static asset */\n'.repeat(40);
  for(const name of ['app-ABCDEF12.js','course-ABCDEF12.css'])await writeFile(join(dir,name),text);
  await writeFile(join(root,'orientation-ui','index.html'),'<main>'+text+'</main>');
  stagingEnv(t);
  const db=await marked(t,'pglite');
  await migrate(db);await seed(db);
  const app=await listen(t,{publicDir:root,getDb:async()=>db});
  const gzip={'accept-encoding':'gzip'};
  for(const name of ['app-ABCDEF12.js','course-ABCDEF12.css']){
    const path='/orientation-ui/assets/'+name;
    const encoded=await app.request(path,{headers:gzip});
    assert.equal(encoded.headers.get('content-encoding'),'gzip');
    assert.equal(encoded.headers.get('cache-control'),'public, max-age=31536000, immutable');
    assert.match(encoded.headers.get('vary'),/Accept-Encoding/i);
    assert.ok(Number(encoded.headers.get('content-length'))<text.length);
    assert.equal(await encoded.text(),text);
    const tag=encoded.headers.get('etag');
    assert.ok(tag);
    const plain=await app.request(path,{headers:{'accept-encoding':'gzip;q=0, *;q=1'}});
    assert.equal(plain.headers.get('content-encoding'),null);
    assert.equal(await plain.text(),text);
    const head=await app.request(path,{headers:gzip,method:'HEAD'});
    assert.equal(head.headers.get('content-length'),encoded.headers.get('content-length'));
    assert.equal(await head.text(),'');
    const same=await app.request(path,{headers:{...gzip,'if-none-match':tag}});
    assert.equal(same.status,304);assert.equal(await same.text(),'');
    const since={'if-modified-since':encoded.headers.get('last-modified')};
    assert.equal((await app.request(path,{headers:since})).status,304);
    assert.equal((await app.request(path,{headers:{...since,'if-none-match':'"different"'}})).status,200);
  }
  const cookie=await signInAs(app,stagingPeople.find(p=>p.role==='learner').email);
  const headers={...gzip,'if-none-match':'*'};
  for(const path of ['/orientation/start','/orientation/service/course','/orientation/service/state?open=start']){
    const result=await app.request(path,{cookie,headers});
    assert.equal(result.status,200);
    assert.equal(result.headers.get('cache-control'),'private, no-store');
    assert.equal(result.headers.get('etag'),null);
    assert.equal(result.headers.get('content-encoding'),'gzip');
    if(path.includes('service')){
      assert.match(result.headers.get('vary'),/Cookie/);
      assert.match(result.headers.get('vary'),/Accept-Encoding/);
      const body=await result.json();assert.equal((body.course??body).steps.length,61);
    }else assert.equal(await result.text(),'<main>'+text+'</main>');
  }
  const owner=await signInAs(app,stagingPeople.find(p=>p.role==='owner').email);
  const open=async cookie=>(await app.request('/orientation/service/state?open=start',{cookie})).json();
  assert.equal((await open(owner)).course,undefined);
  assert.deepEqual(await open(),{user:null});
});

test('the seed adds Casey Learner, a reviewer pinned to no course, and keeps Maya the seeded learner',async t=>{
  stagingEnv(t);
  const db=await marked(t,'pglite');
  await migrate(db);
  await seed(db,{store:objectStore(t),clips:false});
  const learners=stagingPeople.filter(p=>p.role==='learner').map(p=>p.email);
  assert.deepEqual(learners,['maya@example.invalid','casey@example.invalid']);
  const {rows:[casey]}=await db.query(`SELECT a.display_name,(SELECT count(*)::int FROM orientation.course_assignments c WHERE c.person_id=l.person_id) AS pins,
    (SELECT count(*)::int FROM orientation.active_grants g WHERE g.person_id=l.person_id) AS grants
    FROM orientation.logins l JOIN orientation.accounts a USING (email) WHERE l.email='casey@example.invalid' AND l.valid_until IS NULL`);
  assert.deepEqual(casey,{display_name:'Casey Learner',pins:0,grants:0});
  const {rows:[role]}=await db.query("SELECT label,role FROM staging.role_logins WHERE email='casey@example.invalid'");
  assert.deepEqual(role,{label:'Course reviewer',role:'learner'});
});

test('staging reset only drops the database staging:up made, and looks for the course outside the checkout',async()=>{
  const {adminUrl,privateCourseSource}=await import('../../staging/reset.mjs');
  const url='postgresql://orientation@/orientation_staging?host=%2Ftmp%2Fstaging%2Frun&port=5433';
  assert.equal(adminUrl(url),'postgresql://orientation@/postgres?host=%2Ftmp%2Fstaging%2Frun&port=5433');
  for(const other of ['postgres://user@db.example.invalid/orientation','postgresql://orientation@/orientation_test?host=x',undefined,''])
    assert.equal(adminUrl(other),null);
  assert.equal(privateCourseSource({},'/srv/staging-home'),'/srv/staging-home/private-course');
  assert.equal(privateCourseSource({ORIENTATION_STAGING_PRIVATE_COURSE:'/srv/course'},'/srv/staging-home'),'/srv/course');
});
