import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assignVersion,setVersionStatus,versionStatus,writeVersion} from '../server/course-versions.js';
import {manifestHash,publicCourse,validateManifest} from '../server/manifest.js';
import {filmChapters,filmSeconds,syntheticVideoCourse} from '../../staging/video-course.mjs';
import {call,legacyDatabase,signIn} from './support/fixtures.mjs';
import {personOf,videoDatabase,videoVersion} from './support/video.mjs';

const alex='alex@example.invalid',maya='maya@example.invalid',jo='jo@example.invalid';
const clone=value=>JSON.parse(JSON.stringify(value));

test('the opening film is step 1 of the video course and has 4 chapters',()=>{
  const {manifest}=syntheticVideoCourse();
  validateManifest(manifest);
  const [film]=manifest.steps;
  assert.equal(film.kind,'film');
  assert.equal(film.clip.duration,filmSeconds);
  assert.deepEqual(film.chapters.map(c=>c.start),filmChapters);
  assert.equal(film.chapters.length,4);
  // Then 42 lessons, 18 questions and the finish.
  const count=kind=>manifest.steps.filter(s=>s.kind===kind).length;
  assert.deepEqual([count('film'),count('lesson'),count('quiz'),count('finish')],[1,42,18,1]);
  assert.equal(manifest.steps.at(-1).kind,'finish');
});

test('the public view carries no answer key, explanation, object key or hash',()=>{
  const {manifest}=syntheticVideoCourse();
  const shown=JSON.stringify(publicCourse(manifest));
  assert.doesNotMatch(shown,/"answer"|explanation|courses\/|sha256|[0-9a-f]{64}/);
  assert.equal(publicCourse(manifest).steps[0].chapters.length,4);
});

test('manifest validation refuses bad shapes',()=>{
  const {manifest}=syntheticVideoCourse();
  const broken=[
    m=>{m.version='2026-11-16.1'},
    m=>{m.assignment={rule:'everyone'}},
    m=>{m.steps[0].clip.sha256='x'},
    m=>{m.steps[0].clip.key='courses/other/film.mp4'},
    m=>{m.steps[0].captions=undefined},
    m=>{m.steps[0].chapters[1].start=0},
    m=>{m.steps[0].chapters[3].start=filmSeconds},
    m=>{m.steps[1].clip.key=m.steps[0].clip.key},
    m=>{m.steps.pop()},
    m=>{m.steps.find(s=>s.kind==='quiz').answer=9},
  ];
  for(const [i,change] of broken.entries()){
    const m=clone(manifest);change(m);
    assert.throws(()=>validateManifest(m),{code:'ORIENTATION_MANIFEST'},'case '+i);
  }
  // Key order never changes the hash.
  const reordered=Object.fromEntries(Object.entries(manifest).reverse());
  assert.equal(manifestHash(reordered),manifestHash(manifest));
});

test('caption and transcript hashes are checked on the way in, and a written version never changes',async t=>{
  const {db}=await legacyDatabase(t,{migrated:true});
  const course=syntheticVideoCourse();
  const tampered=course.files.map((f,i)=>i?f:{...f,bytes:Buffer.concat([f.bytes,Buffer.from(' ')])});
  await assert.rejects(writeVersion(db,{manifest:course.manifest,files:tampered,reason:'Test'}),{code:'ORIENTATION_COURSE_VERSION'});
  await assert.rejects(writeVersion(db,{manifest:course.manifest,files:course.files.slice(1),reason:'Test'}),{code:'ORIENTATION_COURSE_VERSION'});
  assert.equal((await db.query('SELECT count(*)::int AS n FROM orientation.course_versions')).rows[0].n,0);
  const first=await writeVersion(db,{manifest:course.manifest,files:course.files,reason:'Test'});
  assert.equal(first.written,1+course.files.length);
  // Writing it again writes nothing; a changed manifest under the same name is refused.
  assert.equal((await writeVersion(db,{manifest:course.manifest,files:course.files,reason:'Test'})).written,0);
  const changed=clone(course.manifest);changed.title='Changed synthetic title';
  await assert.rejects(writeVersion(db,{manifest:changed,files:course.files,reason:'Test'}),/different manifest/);
  // Stored rows are append-only, and each stored file still matches its hash.
  await assert.rejects(db.query("UPDATE orientation.course_versions SET steps=1"),{code:'42501'});
  await assert.rejects(db.query("DELETE FROM orientation.course_files"),{code:'42501'});
  const bad=(await db.query("SELECT count(*)::int AS n FROM orientation.course_files WHERE sha256<>encode(sha256(bytes),'hex')")).rows[0].n;
  assert.equal(bad,0);
  await assert.rejects(db.query("INSERT INTO orientation.course_files VALUES ($1,'extra.vtt','x',repeat('0',64))",[videoVersion]),{code:'23514'});
});

test('the video course stays draft, and only the assigned learner gets its media',async t=>{
  const {db,store}=await videoDatabase(t,{pinned:[alex]});
  assert.equal(await versionStatus(db,videoVersion),'draft');
  const query={version:videoVersion,step:'0',kind:'clip'};
  assert.equal((await call(db,'media',{token:await signIn(db,alex),store,query})).status,200);
  for(const email of [maya,jo]){
    const token=await signIn(db,email);
    assert.equal((await call(db,'media',{token,store,query})).status,404,email);
    assert.equal((await call(db,'media',{token,store,query:{...query,kind:'captions'}})).status,404,email);
    const course=(await call(db,'course',{token})).body;
    assert.equal(course.version,'2026-11-16.1',email);
    // The opening film never appears for a learner on 2026-11-16.1.
    assert.doesNotMatch(JSON.stringify(course),/film|Synthetic opening/,email);
  }
  // Still draft after everything above.
  assert.equal(await versionStatus(db,videoVersion),'draft');
  assert.equal((await setVersionStatus(db,{version:videoVersion,status:'disabled',reason:'Test'})).changed,true);
});

test('a draft version is never assigned or served outside a staging or test database',async t=>{
  const {db}=await videoDatabase(t,{pinned:[alex]});
  const pid=await personOf(db,jo);
  // Turn the marker into something that is neither staging nor test, as on a real database.
  await db.query("ALTER TABLE orientation.environment DISABLE TRIGGER USER");
  await db.query("UPDATE orientation.environment SET kind='production'");
  await assert.rejects(assignVersion(db,{personId:pid,version:videoVersion,reason:'Test'}),{code:'ORIENTATION_ENVIRONMENT'});
  // Alex's existing draft pin is ignored, so he sees 2026-11-16.1.
  const course=(await call(db,'course',{token:await signIn(db,alex)})).body;
  assert.equal(course.version,'2026-11-16.1');
});
