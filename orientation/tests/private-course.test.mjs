import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {validateManifest} from '../server/manifest.js';
import {buildPrivateCourse,courseSummary,cueTrack,fastStart,privateVersion} from '../../staging/private-course.mjs';
import {requireOutsideCheckout} from '../../staging/paths.mjs';

// The loader's builder, driven by a synthetic tree laid out like the private
// source. Every file here is generated: no real text, timing or media.
const pad=n=>String(n).padStart(2,'0');
const box=type=>Buffer.concat([Buffer.from([0,0,0,8]),Buffer.from(type)]);
const mp4=(id,indexFirst=true)=>Buffer.concat([Buffer.from([0,0,0,8]),Buffer.from('ftyp'),
  ...(indexFirst?[box('moov'),box('mdat')]:[box('mdat'),box('moov')]),Buffer.from('synthetic '+id)]);
const named={1:'welcome/welcome',4:'meet/meet',9:'video/care',19:'teamwork/teamwork',25:'video/uniform',33:'video/arrive'};
const group=n=>n<9?'meet':n<16?'guest':n<27?'skills':n<36?'expectations':'finish';
const checkpoints=[6,15,24,28,35,41];
const cues=[[0,'Synthetic line one.'],[1,'Synthetic line two.']];

async function syntheticSource(t){
  const root=await mkdtemp(join(tmpdir(),'synthetic-private-source-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const put=async(path,data)=>{await mkdir(dirname(join(root,path)),{recursive:true});await writeFile(join(root,path),data)};
  const slides=Array.from({length:42},(_,i)=>{
    const n=i+1;
    return {id:`slide-${pad(n)}`,title:`Synthetic slide ${n}`,body:'',narration:'Synthetic.',
      ...(checkpoints.includes(n)?{quiz:{id:'checkpoint',questions:[0,1,2].map(q=>({id:`q${q}`,prompt:`Synthetic ${n}.${q}`,
        options:['One','Two','Three'],correctIndex:q,feedback:'Synthetic.'}))}}:{})};
  });
  await put('leader-build/course/revision.json',JSON.stringify({courseId:'synthetic',version:'synthetic',title:'Synthetic',slides,
    acknowledgments:['Synthetic one.','Synthetic two.','Synthetic three.']}));
  await put('leader-build/course/verified.json',JSON.stringify({'slide-09':'0'.repeat(64)}));
  await put('leader-build/course/timing.json',JSON.stringify({'09':cues}));
  for(let n=1;n<=42;n++){
    await put(`leader-${named[n]||group(n)+'/slide-'+pad(n)}.mp4`,mp4('lesson '+n));
    await put(`leader-build/course/narration/slide-${pad(n)}.txt`,`Synthetic narration ${n}.\n`);
    if(![1,9,19].includes(n))await put(`leader-asr/aligned/slide-${pad(n)}.json`,JSON.stringify(cues));
  }
  for(const name of ['welcome','teamwork'])await put(`leader-audio/${name}.json`,JSON.stringify(cues));
  // The opening film has its index last, as the real one does, so it must be remuxed.
  await put('leader-feature/scored.mp4',mp4('film',false));
  await put('leader-feature/scored.vtt','WEBVTT\n\n00:00.000 --> 00:01.000\nSynthetic.\n');
  await put('leader-feature/scored.json',JSON.stringify({chapters:[0,45,90,135],duration:180,cues:[],narration:'Synthetic film.'}));
  for(let s=2;s<=6;s++){
    await put(`leader-series/story-${s}.mp4`,mp4('story '+s));
    await put(`leader-series/story-${s}.vtt`,'WEBVTT\n\n00:00.000 --> 00:01.000\nSynthetic.\n');
    await put(`leader-series/story-${s}.json`,JSON.stringify({duration:190,narration:'Synthetic story.'}));
  }
  return root;
}
const probe=async path=>path.includes('scored')?180:path.includes('story-')?190:3;
const remuxed=[];
const remux=async path=>{remuxed.push(path);return mp4('remuxed')};

test('the builder maps the source layout to a valid version with the opening film first',async t=>{
  const root=await syntheticSource(t);
  const course=await buildPrivateCourse(root,{probe,remux});
  validateManifest(course.manifest);
  const summary=courseSummary(course);
  assert.deepEqual({...summary,clipBytes:undefined},{version:privateVersion,steps:6+42+18+1,films:6,lessons:42,questions:18,acknowledgments:3,
    clips:48,clipBytes:undefined,clipSeconds:180+5*190+42*3,captionFiles:48,transcriptFiles:48,openingFilm:{seconds:180,chapters:4},remuxed:1});
  const [film]=course.manifest.steps;
  assert.equal(film.kind,'film');
  assert.deepEqual(film.chapters.map(c=>c.start),[0,45,90,135]);
  // Only the film had its index last, and its stored bytes now have it first.
  assert.equal(remuxed.length,1);
  assert.match(remuxed[0],/scored\.mp4$/);
  assert(fastStart(course.clips[0].bytes));
  // Each story plays right before the slide the source build names.
  const order=course.manifest.steps.filter(s=>s.kind!=='quiz').map(s=>s.clip?.key.split('/').pop()??'finish');
  for(const [story,slide] of [[2,7],[3,16],[4,25],[5,29],[6,36]])assert.equal(order.indexOf(`story-${story}.mp4`)+1,order.indexOf(`lesson-${pad(slide)}.mp4`));
  // Checkpoints close slides 6, 15, 24, 28, 35 and 41; slide 42 ends the last part.
  const kinds=course.manifest.steps.map(s=>s.kind);
  assert.equal(kinds.at(-2),'lesson');
  assert.equal(kinds.at(-1),'finish');
});

test('captions are rebuilt from cue timing and must fit inside the clip',()=>{
  assert.equal(cueTrack([[0,'A'],[1.5,'B']],3).toString(),'WEBVTT\n\n00:00:00.000 --> 00:00:01.500\nA\n\n00:00:01.500 --> 00:00:03.000\nB\n\n');
  assert.throws(()=>cueTrack([[0,'A'],[5,'B']],3),{code:'ORIENTATION_SOURCE'});
  assert.equal(fastStart(mp4('x',false)),false);
  // Media data that happens to contain the letters "moov" does not fool the check.
  const tricky=Buffer.concat([Buffer.from([0,0,0,8]),Buffer.from('ftyp'),Buffer.from([0,0,0,12]),Buffer.from('mdatmoov'),box('moov')]);
  assert.equal(fastStart(tricky),false);
  assert.equal(fastStart(Buffer.concat([Buffer.from([0,0,0,8]),Buffer.from('ftyp'),box('moov'),box('free'),box('mdat')])),true);
});

test('the loader refuses a course folder inside the checkout',()=>{
  assert.throws(()=>requireOutsideCheckout(new URL('../..',import.meta.url).pathname,'The course folder'),{code:'ORIENTATION_ENVIRONMENT'});
});
