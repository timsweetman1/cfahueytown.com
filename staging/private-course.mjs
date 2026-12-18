// Builds a course version from the unpacked private course source. The source
// lives outside every checkout and its contents never enter git: this file only
// knows the source's layout (folder and file names, JSON keys), never its text.
// Probing and remuxing are injected, so tests drive it with a synthetic tree.
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {manifestFormat,sha256} from '../orientation/server/manifest.js';

export const privateVersion='2026-12-16-first-shift-shift-leader';
// Slides that close a checkpoint, and the slide each story plays before.
const checkpoints=[6,15,24,28,35,41];
const storyBefore={7:2,16:3,25:4,29:5,36:6};
// Slides whose clip is a named film rather than slide-NN.mp4 (the source build's mapping).
const namedClips={1:'welcome/welcome',4:'meet/meet',9:'video/care',19:'teamwork/teamwork',25:'video/uniform',33:'video/arrive'};
const group=n=>n<9?'meet':n<16?'guest':n<27?'skills':n<36?'expectations':'finish';
const pad=n=>String(n).padStart(2,'0');

function sourceError(message){const error=new Error('Private course source: '+message);error.code='ORIENTATION_SOURCE';return error}
// Pure: the top-level box types of an MP4, in order. Walking the boxes (rather
// than searching for the bytes "moov") cannot be fooled by media data that
// happens to contain those four letters.
export function topLevelBoxes(bytes){
  const types=[];
  for(let at=0;at+8<=bytes.length;){
    let size=bytes.readUInt32BE(at);
    const type=bytes.toString('latin1',at+4,at+8);
    if(size===1){if(at+16>bytes.length)break;size=Number(bytes.readBigUInt64BE(at+8))}
    else if(size===0)size=bytes.length-at;
    if(size<8)break;
    types.push(type);
    at+=size;
  }
  return types;
}
// Pure: whether an MP4's index (moov) comes before its media data (mdat).
export function fastStart(bytes){
  const boxes=topLevelBoxes(bytes),moov=boxes.indexOf('moov'),mdat=boxes.indexOf('mdat');
  return boxes[0]==='ftyp'&&moov>0&&mdat>0&&moov<mdat;
}
const stamp=t=>{
  const ms=Math.round(t*1000),h=Math.floor(ms/3600000),m=Math.floor(ms/60000)%60,s=Math.floor(ms/1000)%60;
  return `${pad(h)}:${pad(m)}:${pad(s)}.${String(ms%1000).padStart(3,'0')}`;
};
// Pure: WebVTT from [start, line] cues, each ending where the next starts.
export function cueTrack(cues,duration){
  let track='WEBVTT\n\n';
  cues.forEach(([start,line],i)=>{
    const end=i+1<cues.length?cues[i+1][0]:duration;
    if(!(start>=0&&start<end&&end<=duration+0.01))throw sourceError('a caption cue falls outside its clip.');
    track+=`${stamp(start)} --> ${stamp(Math.min(end,duration))}\n${line}\n\n`;
  });
  return Buffer.from(track);
}

// `probe(path)` returns a clip's duration in seconds; `remux(path)` returns the
// clip's bytes rewritten with its index first, without re-encoding.
export async function buildPrivateCourse(root,{probe,remux,version=privateVersion}){
  const json=async path=>JSON.parse(await readFile(join(root,path),'utf8'));
  const text=async path=>(await readFile(join(root,path),'utf8')).trim();
  const revision=await json('leader-build/course/revision.json');
  const slides=revision.slides;
  if(slides?.length!==42)throw sourceError('expected 42 slides.');
  const verified=await json('leader-build/course/verified.json');
  const timing=await json('leader-build/course/timing.json');
  const files=[],clips=[],remuxed=[];
  const file=(name,bytes)=>{files.push({name,bytes});return {name,sha256:sha256(bytes)}};
  async function clip(id,path){
    const full=join(root,path);
    let bytes=await readFile(full);
    if(!fastStart(bytes)){bytes=await remux(full);remuxed.push(id);if(!fastStart(bytes))throw sourceError(`${path} still has its index last after remuxing.`)}
    const duration=Math.round(await probe(full)*1000)/1000;
    const key=`courses/${version}/${id}.mp4`;
    clips.push({key,bytes,duration});
    return {clip:{key,sha256:sha256(bytes),size:bytes.length,duration}};
  }
  async function film(id,folder,stem,module,title){
    const info=await json(`${folder}/${stem}.json`);
    const media=await clip(id,`${folder}/${stem}.mp4`);
    const step={kind:'film',module,title,...media,
      captions:file(`${id}.vtt`,await readFile(join(root,`${folder}/${stem}.vtt`))),
      transcript:file(`${id}.txt`,Buffer.from(String(info.narration).trim()+'\n'))};
    if(Array.isArray(info.chapters))step.chapters=info.chapters.map((start,i)=>({start,title:`Chapter ${i+1}`}));
    return step;
  }
  // Modules follow the checkpoints. Slide 42 comes after the last one and joins the last module.
  const moduleOf=n=>{const m=checkpoints.findIndex(end=>n<=end);return m<0?checkpoints.length-1:m};
  const steps=[await film('film-opening','leader-feature','scored',0,'Opening film')];
  for(const [i,slide] of slides.entries()){
    const n=i+1,id=`lesson-${pad(n)}`;
    if(slide.id!==`slide-${pad(n)}`)throw sourceError(`slide ${n} is out of order.`);
    if(storyBefore[n])steps.push(await film(`story-${storyBefore[n]}`,'leader-series',`story-${storyBefore[n]}`,moduleOf(n),`Story ${storyBefore[n]-1}`));
    const media=await clip(id,`leader-${namedClips[n]||group(n)+'/slide-'+pad(n)}.mp4`);
    const cues=verified[slide.id]?timing[pad(n)]
      :n===1?await json('leader-audio/welcome.json'):n===19?await json('leader-audio/teamwork.json')
      :await json(`leader-asr/aligned/slide-${pad(n)}.json`);
    if(!Array.isArray(cues)||!cues.length)throw sourceError(`slide ${n} has no caption timing.`);
    steps.push({kind:'lesson',module:moduleOf(n),title:slide.title,...(slide.body?{body:slide.body}:{}),...media,
      captions:file(`${id}.vtt`,cueTrack(cues,media.clip.duration)),
      transcript:file(`${id}.txt`,Buffer.from((await text(`leader-build/course/narration/slide-${pad(n)}.txt`))+'\n'))});
    for(const q of slide.quiz?.questions||[])steps.push({kind:'quiz',module:moduleOf(n),prompt:q.prompt,choices:q.options,
      answer:q.correctIndex,...(q.feedback?{explanation:q.feedback}:{})});
  }
  steps.push({kind:'finish'});
  const manifest={format:manifestFormat,version,title:'Orientation with video (review build)',assignment:{rule:'explicit'},
    modules:checkpoints.map((_,m)=>({title:`Part ${m+1}`})),acknowledgments:revision.acknowledgments,steps};
  return {manifest,files,clips,remuxed};
}

// Counts and durations only: safe to print.
export function courseSummary({manifest,files,clips,remuxed}){
  const count=kind=>manifest.steps.filter(s=>s.kind===kind).length;
  const film=manifest.steps[0];
  return {version:manifest.version,steps:manifest.steps.length,films:count('film'),lessons:count('lesson'),questions:count('quiz'),
    acknowledgments:manifest.acknowledgments.length,clips:clips.length,clipBytes:clips.reduce((n,c)=>n+c.bytes.length,0),
    clipSeconds:Math.round(clips.reduce((n,c)=>n+c.duration,0)*10)/10,captionFiles:files.filter(f=>f.name.endsWith('.vtt')).length,
    transcriptFiles:files.filter(f=>f.name.endsWith('.txt')).length,openingFilm:{seconds:film.clip.duration,chapters:film.chapters?.length||0},remuxed:remuxed.length};
}
