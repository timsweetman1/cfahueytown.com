// Run after npm run build. Only a new database on the loopback test server
// and runtime-generated media in the system temp directory are used.
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {gzipSync} from 'node:zlib';
import {chromium} from '@playwright/test';
import {freshPostgres} from '../tests/support/postgres.mjs';
import {markDisposable} from '../tests/support/disposable.mjs';
import {call,signIn} from '../tests/support/fixtures.mjs';
import {migrate} from '../server/migrate.js';
import {learnerFixture} from '../e2e/learner-fixture.mjs';
import {ownerFixture} from '../e2e/owner-fixture.mjs';
import {seed} from '../../staging/seed.mjs';
import {stagingPeople} from '../../staging/synthetic.mjs';
import {syntheticVideoCourse,videoVersion} from '../../staging/video-course.mjs';
import {blockOutbound} from '../../staging/network-guard.mjs';
import {createStagingServer} from '../../staging/server.mjs';

const warmups=5,runs=30,phoneRuns=5;
const email=role=>stagingPeople.find(p=>p.role===role).email;
const percentile=(numbers,p)=>numbers.slice().sort((a,b)=>a-b)[Math.ceil(numbers.length*p)-1];
const check=(ok,label)=>{if(!ok)throw Object.assign(new Error(),{check:label})};

// Repeat the seed's three published assignments for 32 more synthetic learners.
// Include history, actual thread previews and nonzero unread counters.
async function populate(db){
  await db.query(`INSERT INTO orientation.accounts(email,display_name)
    SELECT 'bench-'||n||'@example.invalid','Synthetic '||n FROM generate_series(1,32) n`);
  await db.query(`INSERT INTO orientation.training_assignments(person_id,station,version_id,stage,position,assigned_by)
    SELECT l.person_id,a.station,a.version_id,a.stage,a.position+row_number() OVER (),a.assigned_by
    FROM orientation.logins l CROSS JOIN orientation.training_assignments a WHERE l.email LIKE 'bench-%'`);
  await db.query(`INSERT INTO orientation.training_events(assignment_id,rev,actor,kind,detail)
    SELECT id,0,assigned_by,'assign',jsonb_build_object('station',station,'cycle',1)
    FROM orientation.training_assignments a WHERE NOT EXISTS
      (SELECT 1 FROM orientation.training_events e WHERE e.assignment_id=a.id)`);
  await db.query(`INSERT INTO orientation.training_staff(assignment_id,person_id,added_by)
    SELECT a.id,l.person_id,a.assigned_by FROM orientation.training_assignments a,orientation.logins l
    WHERE l.email=$1 AND NOT EXISTS (SELECT 1 FROM orientation.training_staff s WHERE s.assignment_id=a.id)`,[email('trainer')]);
  await db.query(`INSERT INTO orientation.training_observations(assignment_id,step,performer,observer,observed_at,level)
    SELECT a.id,v.body#>>'{sections,0,steps,0,key}',a.person_id,l.person_id,
      date_trunc('milliseconds',now())-n*interval '1 hour',1+n%3
    FROM orientation.training_assignments a JOIN orientation.training_versions v ON a.version_id=v.id,
      orientation.logins l,generate_series(1,4) n WHERE l.email=$1`,[email('trainer')]);
  await db.query(`INSERT INTO orientation.threads(assignment_id) SELECT id FROM orientation.training_assignments;
    UPDATE orientation.threads SET last_seq=1;
    INSERT INTO orientation.thread_messages(thread_id,seq,author,body)
      SELECT t.id,1,a.person_id,'Synthetic check-in' FROM orientation.threads t
      JOIN orientation.training_assignments a ON a.id=t.assignment_id;
    INSERT INTO orientation.channels(kind,station) SELECT DISTINCT 'station',station FROM orientation.training_assignments;
    UPDATE orientation.channels SET last_seq=1;
    INSERT INTO orientation.channel_messages(channel_id,seq,author,body)
      SELECT c.id,1,a.assigned_by,'Synthetic update' FROM orientation.channels c
      JOIN (SELECT DISTINCT station,assigned_by FROM orientation.training_assignments) a USING(station);
    INSERT INTO orientation.channel_reads(person_id,channel_id,last_seq)
      SELECT l.person_id,c.id,1 FROM orientation.channels c CROSS JOIN orientation.logins l
      WHERE l.person_id=(SELECT assigned_by FROM orientation.training_assignments LIMIT 1);
    ANALYZE;`);
  return (await db.query(`SELECT (SELECT count(*)::int FROM orientation.accounts) accounts,
    (SELECT count(*)::int FROM orientation.training_assignments) assignments,
    (SELECT count(*)::int FROM orientation.training_observations) observations,
    (SELECT count(*)::int FROM orientation.threads) threads,
    (SELECT count(*)::int FROM orientation.training_events) events,
    (SELECT (manifest#>>'{steps,1,clip,size}')::int FROM orientation.course_versions LIMIT 1) AS "clipBytes"`)).rows[0];
}

async function benchmark(db,counter){
  const tokens={};
  for(const role of ['learner','trainer','shift_leader','owner'])tokens[role]=await signIn(db,email(role));
  const read=(role,op,query={})=>()=>call(db,op,{token:tokens[role],query});
  const steps=syntheticVideoCourse().manifest.steps;
  let step=0;
  const advance=()=>call(db,'progress',{token:tokens.shift_leader,
    body:{step,id:randomUUID(),cycleKey:videoVersion,answer:steps[step].answer}});
  const cases=[
    ['course',read('learner','course'),b=>b.steps.length===62],
    ['today',read('trainer','today'),b=>b.training.length===99],
    ['board',read('trainer','board'),b=>b.cards.length===99],
    ['coverage',read('shift_leader','coverage'),b=>b.assignments.length===99&&b.assignments.every(a=>a.trainers.some(t=>t.assigned))],
    ['inbox',read('trainer','inbox'),b=>b.unread===99&&b.threads.length===99],
    ['channels',read('trainer','channels'),b=>b.unread===3],
    ['owner',read('owner','owner'),b=>b.counts.progress>=33],
    ['filtered',read('owner','owner',{filter:'repeat'}),b=>b.rows.length===33],
    ['audit',read('owner','admin',{action:'audit'}),b=>b.rows.length>=99],
    ['progress',advance,b=>b.next===step+1],
  ];
  const stats={};
  for(const [name,run,valid] of cases){
    const times=[],counts=[];
    for(let i=-warmups;i<runs;i++){
      // Answer each intervening quiz once, outside the timed media advance.
      if(name==='progress'){
        for(;steps[step].kind==='quiz';step++){
          const {status,body}=await advance();
          check(status===200&&body.next===step+1&&body.answer===steps[step].answer,'quiz');
        }
      }
      counter.n=0;
      const start=performance.now();
      const result=await run();
      const ms=performance.now()-start;
      check(result.status===200&&valid(result.body),name);
      if(name==='progress')step++;
      if(i>=0){times.push(ms);counts.push(counter.n)}
    }
    check(new Set(counts).size===1,name+' query variance');
    stats[name]={p50:+percentile(times,.5).toFixed(3),p95:+percentile(times,.95).toFixed(3),queries:counts[0]};
    console.error('Measured',name,stats[name]);
  }
  return stats;
}

async function browsers(base){
  const executablePath=process.env.PLAYWRIGHT_CHROMIUM_PATH||(existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined);
  const browser=await chromium.launch({executablePath});
  const phone={width:390,height:844};
  async function open(role,mobile){
    const context=await browser.newContext({viewport:mobile?phone:{width:1366,height:768},deviceScaleFactor:mobile?2:1});
    const response=await context.request.post(base+'/orientation/service/stagingLogin',{headers:{Origin:base},data:{email:email(role)}});
    check(response.ok(),'sign-in');
    const page=await context.newPage();
    page.setDefaultTimeout(45000);
    return page;
  }
  const screens={},useful=[],playing=[];
  try{
    // Count the entire cold first screen through network idle, before any taps.
    for(const [name,role,path,selector] of [
      ['learner','learner','start','.resume-home button'],['trainer','trainer','start','.today-list li'],
      ['leader','shift_leader','start','.coverage-list li'],['owner','owner','start','[data-record]'],
      ['admin','admin','start','.lesson h1'],['administration','owner','admin','main.staff section li'],
      ['inbox','trainer','inbox','.comms-list time'],['dashboard','shift_leader','dashboard','.dashboard .conversation textarea'],
    ]){
      const page=await open(role,role==='learner');
      const assets=[];
      let requests=0;
      page.on('request',req=>{if(new URL(req.url()).origin===base)requests++});
      page.on('response',res=>{
        const type=res.request().resourceType();
        if(['script','stylesheet'].includes(type))assets.push(res.body().then(bytes=>[type,gzipSync(bytes).length]));
      });
      await page.goto(base+'/orientation/'+path);
      await page.locator(selector).first().waitFor();
      if(name==='dashboard'){
        await page.getByRole('searchbox').fill('Synthetic check-in');
        await page.locator('.dashboard-center section[aria-label="Message search results"] a').nth(98).waitFor();
      }
      await page.waitForLoadState('networkidle');
      const sizes=await Promise.all(assets);
      const size=kind=>sizes.reduce((n,[t,b])=>n+(kind===t?b:0),0);
      screens[name]={js:size('script'),css:size('stylesheet'),requests};
      await page.context().close();
      console.error('Measured',name,screens[name]);
    }
    for(let i=0;i<phoneRuns;i++){
      const page=await open('learner',true);
      const cdp=await page.context().newCDPSession(page);
      await cdp.send('Emulation.setCPUThrottlingRate',{rate:4});
      await cdp.send('Network.enable');
      await cdp.send('Network.emulateNetworkConditions',{offline:false,latency:150,
        downloadThroughput:1600000/8,uploadThroughput:750000/8,connectionType:'cellular3g'});
      await page.addInitScript(()=>{
        document.addEventListener('click',event=>{
          if(event.target.closest('.resume-home button'))window.openedAt=performance.now();
        },true);
        document.addEventListener('playing',event=>{
          if(event.target instanceof HTMLVideoElement&&window.openedAt&&!window.firstPlay)
            window.firstPlay=performance.now()-window.openedAt;
        },true);
        new MutationObserver((_,watch)=>{
          if(!document.querySelector('.resume-home button'))return;
          watch.disconnect();
          requestAnimationFrame(()=>requestAnimationFrame(()=>{window.usefulAt=performance.now()}));
        }).observe(document,{childList:true,subtree:true});
      });
      await page.goto(base+'/orientation/start',{waitUntil:'commit'});
      await page.waitForFunction(()=>window.usefulAt>0);
      await page.locator('.resume-home button').click();
      await page.waitForFunction(()=>window.firstPlay>0);
      const sample=await page.evaluate(()=>[window.usefulAt,window.firstPlay].map(Math.round));
      useful.push(sample[0]);playing.push(sample[1]);
      console.error('Phone',i+1,sample);
      await page.context().close();
    }
    return {chromium:browser.version(),screens,phone:{useful,playing,usefulMedian:percentile(useful,.5),playingMedian:percentile(playing,.5)}};
  }finally{await browser.close()}
}

async function main(){
  check(['127.0.0.1','localhost'].includes(new URL(process.env.ORIENTATION_TEST_POSTGRES_URL).hostname),'loopback database');
  process.env.ORIENTATION_STAGING='1';
  const guard=blockOutbound(),cleanup=[],counter={n:0};
  try{
    const {pool}=await freshPostgres({after:fn=>cleanup.push(fn)},{mark:false});
    // Count at the client, once for both pool.query and transaction queries.
    pool.on('connect',client=>{
      const query=client.query;
      client.query=function(...args){counter.n++;return query.apply(this,args)};
    });
    await markDisposable(pool,'staging');
    await migrate(pool);
    await seed(pool);
    await ownerFixture(pool);
    const media=await learnerFixture(pool);
    cleanup.push(media.cleanup);
    const data=await populate(pool);
    console.error('Synthetic fixture',data);
    const first=await call(pool,'progress',{token:await signIn(pool,email('learner')),body:{id:randomUUID(),step:0,cycleKey:videoVersion}});
    check(first.body.next===1,'reach lesson');
    const {server}=createStagingServer({getDb:async()=>pool,store:media.store,mailIntervalMs:0});
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    cleanup.push(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections()}));
    const api=await benchmark(pool,counter);
    // Use a separate pin for the committed write samples so the browser
    // always starts on lesson one.
    const ui=await browsers('http://'+server.address().address+':'+server.address().port);
    check(!guard.attempts.length,'outbound attempted');
    console.log(JSON.stringify({data,runs,warmups,...ui,api},null,2));
  }finally{
    for(const fn of cleanup.reverse())await fn();
    guard.restore();
  }
}
// Do not print browser exceptions, query arguments, bodies or private links.
main().catch(error=>{
  console.error('Benchmark failed',error.check||error.code||error.name,error.stack?.match(/perf\.mjs:\d+/)?.[0]||'');
  process.exitCode=1;
});
