import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {setVersionStatus} from '../server/course-versions.js';
import {linkSeconds} from '../server/media.js';
import {call,signIn} from './support/fixtures.mjs';
import {videoDatabase,videoVersion} from './support/video.mjs';

// A12, API half: the version-aware media op and the signed links it hands out.
const alex='alex@example.invalid',maya='maya@example.invalid';
const media=(db,token,store,query)=>call(db,'media',{token,store,query:{version:videoVersion,...query}});

// Serves the store's signed links the way staging does, on a loopback port.
async function serveStore(t,store){
  const server=createServer((req,res)=>store.serve(req,res,new URL(req.url,'http://staging.invalid')).then(handled=>{
    if(!handled){res.statusCode=404;res.end()}
  }));
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>new Promise(done=>server.close(done)));
  return path=>`http://127.0.0.1:${server.address().port}${path}`;
}

test('media refuses without a session, and for a learner not pinned to the version',async t=>{
  const {db,store}=await videoDatabase(t);
  const anonymous=await media(db,undefined,store,{step:'0',kind:'clip'});
  assert.equal(anonymous.status,401);
  assert.equal(anonymous.body.url,undefined);
  // Maya is on 2026-11-16.1, so the video course does not exist for her.
  const unpinned=await media(db,await signIn(db,maya),store,{step:'0',kind:'clip'});
  assert.equal(unpinned.status,404);
  assert.deepEqual(Object.keys(unpinned.body),['error']);
  const wrongVersion=await call(db,'media',{token:await signIn(db,alex),store,query:{version:'2026-11-16.1',step:'0',kind:'clip'}});
  assert.equal(wrongVersion.status,404);
});

test('media refuses a step the learner has not reached, and unknown steps or kinds',async t=>{
  const {db,store}=await videoDatabase(t);
  const token=await signIn(db,alex);
  assert.equal((await media(db,token,store,{step:'0',kind:'clip'})).status,200);
  for(const kind of ['clip','captions','transcript']){
    const ahead=await media(db,token,store,{step:'1',kind});
    assert.equal(ahead.status,403,kind);
    assert.equal(ahead.body.url,undefined);
  }
  // Step 7 is a checkpoint question, which has no media at all.
  for(const query of [{step:'7',kind:'clip'},{step:'999',kind:'clip'},{step:'-1',kind:'clip'},{step:'0',kind:'poster'},{step:'x',kind:'clip'}]){
    assert.equal((await media(db,token,store,query)).status,404,JSON.stringify(query));
  }
  // Finishing step 0 reaches step 1.
  const done=await call(db,'progress',{token,body:{step:0,id:randomUUID(),cycleKey:videoVersion}});
  assert.equal(done.status,200);
  assert.equal(done.body.next,1);
  assert.equal((await media(db,token,store,{step:'1',kind:'clip'})).status,200);
});

test('a clip link works for 300 seconds, answers a range with 206, and then expires',async t=>{
  const clock={now:Date.parse('2027-01-04T15:00:00Z')};
  const {db,store,course}=await videoDatabase(t,{clock});
  const at=await serveStore(t,store);
  const token=await signIn(db,alex);
  const link=await media(db,token,store,{step:'0',kind:'clip'});
  assert.equal(link.status,200);
  assert.equal(link.headers['cache-control'],'private, no-store');
  assert.equal(linkSeconds,300);
  const url=new URL(link.body.url,'http://staging.invalid');
  assert.equal(Number(url.searchParams.get('expires'))-clock.now/1000,300);
  // The link names the object only: no address, session token or person id.
  assert.doesNotMatch(link.body.url,/example\.invalid|hueytown-orientation|[0-9a-f]{8}-[0-9a-f]{4}-/);
  const clip=course.clips[0].bytes;
  const whole=await fetch(at(link.body.url));
  assert.equal(whole.status,200);
  assert.equal(whole.headers.get('content-type'),'video/mp4');
  assert.equal(whole.headers.get('accept-ranges'),'bytes');
  assert.deepEqual(Buffer.from(await whole.arrayBuffer()),clip);
  const part=await fetch(at(link.body.url),{headers:{range:'bytes=10-19'}});
  assert.equal(part.status,206);
  assert.equal(part.headers.get('content-range'),`bytes 10-19/${clip.length}`);
  assert.deepEqual(Buffer.from(await part.arrayBuffer()),clip.subarray(10,20));
  assert.equal((await fetch(at(link.body.url),{headers:{range:`bytes=${clip.length}-`}})).status,416);
  clock.now+=299*1000;
  assert.equal((await fetch(at(link.body.url),{headers:{range:'bytes=0-0'}})).status,206);
  clock.now+=1000;
  const expired=await fetch(at(link.body.url));
  assert.equal(expired.status,403);
  await expired.arrayBuffer();
  // A tampered link is refused the same way.
  const tampered=link.body.url.replace('film-opening','lesson-01');
  assert.equal((await fetch(at(tampered))).status,403);
});

test('captions and transcripts come from the authenticated path with nosniff',async t=>{
  const {db,store,course}=await videoDatabase(t);
  const token=await signIn(db,alex);
  const captions=await media(db,token,store,{step:'0',kind:'captions'});
  assert.equal(captions.status,200);
  assert.equal(captions.headers['content-type'],'text/vtt; charset=utf-8');
  assert.equal(captions.headers['x-content-type-options'],'nosniff');
  assert.equal(captions.headers['cache-control'],'private, no-store');
  assert.deepEqual(Buffer.from(captions.bytes),course.files.find(f=>f.name==='film-opening.vtt').bytes);
  assert.match(Buffer.from(captions.bytes).toString(),/^WEBVTT\n/);
  const transcript=await media(db,token,store,{step:'0',kind:'transcript'});
  assert.equal(transcript.status,200);
  assert.equal(transcript.headers['content-type'],'text/plain; charset=utf-8');
  assert.equal(transcript.headers['x-content-type-options'],'nosniff');
});

test('without a configured store, a clip answers that video is unavailable and captions still work',async t=>{
  const {db}=await videoDatabase(t);
  const token=await signIn(db,alex);
  const clip=await call(db,'media',{token,query:{version:videoVersion,step:'0',kind:'clip'}});
  assert.equal(clip.status,503);
  assert.match(clip.body.error,/transcript/);
  assert.equal((await call(db,'media',{token,query:{version:videoVersion,step:'0',kind:'captions'}})).status,200);
});

test('a disabled version issues no new links, and a revoked session gets none',async t=>{
  const {db,store}=await videoDatabase(t);
  const token=await signIn(db,alex);
  assert.equal((await media(db,token,store,{step:'0',kind:'clip'})).status,200);
  await db.query('UPDATE orientation.accounts SET active=false WHERE email=$1',[alex]);
  assert.equal((await media(db,token,store,{step:'0',kind:'clip'})).status,401);
  await db.query('UPDATE orientation.accounts SET active=true WHERE email=$1',[alex]);
  await setVersionStatus(db,{version:videoVersion,status:'disabled',reason:'Test disable'});
  const paused=await media(db,token,store,{step:'0',kind:'clip'});
  assert.equal(paused.status,409);
  assert.equal(paused.body.url,undefined);
});
