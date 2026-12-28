// Test-only routes, attached only by the in-memory Playwright server.
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ffmpegClips,syntheticVideoCourse,videoVersion} from '../../staging/video-course.mjs';
import {localObjectStore} from '../server/object-store.js';
import {assignVersion,writeVersion} from '../server/course-versions.js';
import {manage} from '../server/accounts.js';
import {digest} from '../server/values.js';
import {deliverPending} from '../../staging/mail-sink.mjs';

export async function learnerFixture(db){
 const root=await mkdtemp(join(tmpdir(),'od1-e2e-media-'));
 const store=localObjectStore({root,signingKey:'synthetic-playwright-signing-key-only'});
 const encoder=await ffmpegClips();
 try{
  // Reuse encoded synthetic bytes at distinct manifest keys, keeping startup small.
  await encoder.prepare([['film.mp4',180],['lesson.mp4',2]]);
  const course=syntheticVideoCourse({clipOf:key=>encoder.clipOf(key.includes('film-opening')?'film.mp4':'lesson.mp4')});
  for(const clip of course.clips)await store.put(clip.key,clip.bytes);
  await writeVersion(db,{manifest:course.manifest,files:course.files,reason:'Synthetic Playwright fixture'});
 }finally{await encoder.cleanup()}
 for(const email of ['maya@example.invalid','riley@example.invalid']){
  const {rows:[person]}=await db.query('SELECT person_id FROM orientation.logins WHERE email=$1 AND valid_until IS NULL',[email]);
  await assignVersion(db,{personId:person.person_id,version:videoVersion,reason:'Synthetic Playwright fixture'});
 }
 const workerKey=randomUUID()+randomUUID();process.env.ORIENTATION_WORKER_FINGERPRINT=digest(workerKey);
 const links=new Map();
 async function route(req,res){
  const url=new URL(req.url,'http://test.invalid');
  if(!url.pathname.startsWith('/__e2e/'))return false;
  res.setHeader('Content-Type','application/json');res.setHeader('Cache-Control','no-store');
  if(url.pathname==='/__e2e/setup'&&req.method==='POST'){
   const email=url.searchParams.get('email')==='riley@example.invalid'?'riley@example.invalid':'maya@example.invalid';
   await db.query('DELETE FROM orientation.activity WHERE email=$1',[email]);
   // A prior synthetic rehearsal may have assigned a second round.
   await db.query('DELETE FROM orientation.recertifications WHERE email=$1 AND course_version=$2',[email,videoVersion]);
   await db.query('DELETE FROM orientation.completion_alerts WHERE email=$1',[email]);
   await db.query('DELETE FROM orientation.limits');
   await manage(db,{email:'owner@example.invalid',manager:true},{email,action:'reset',delivery:'email'},{managers:[]});
   await deliverPending(db,{workerKey,onDelivery:message=>links.set(message.id,message.link)});
   const {rows:[sink]}=await db.query('SELECT job_id,link_path FROM staging.mail_sink ORDER BY id DESC LIMIT 1');
   res.end(JSON.stringify({link:links.get(sink.job_id),storedLink:sink.link_path}));return true;
  }
  if(url.pathname==='/__e2e/evidence'){
   const {rows:[counts]}=await db.query(`SELECT
    (SELECT count(*)::int FROM orientation.activity WHERE email=$1 AND version=$2 AND step=61 AND passed) AS receipts,
    (SELECT count(*)::int FROM orientation.completion_alerts WHERE email=$1 AND version=$2) AS events`,['maya@example.invalid',videoVersion]);
   res.end(JSON.stringify(counts));return true;
  }
  res.statusCode=404;res.end('{}');return true;
 }
 return {store,route,cleanup:()=>rm(root,{recursive:true,force:true})};
}
