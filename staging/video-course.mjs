// A synthetic video course with the shape of the real later revision: an
// opening film with four chapters, then 42 lessons in six modules with three
// checkpoint questions after each module, then the acknowledgment. Nothing in
// it is real course text. Clip bytes are made at run time and never committed.
import {execFile} from 'node:child_process';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {manifestFormat,sha256} from '../orientation/server/manifest.js';
import {lessonCount,pad} from './synthetic.mjs';

export const videoVersion='synthetic-video-1';
const ends=[6,15,24,28,35,42];
export const filmSeconds=180;
export const filmChapters=[0,45,90,135];
const lessonSeconds=2;
const run=promisify(execFile);

const stamp=s=>`${String(Math.floor(s/60)).padStart(2,'0')}:${String(s%60).padStart(2,'0')}.000`;
function vtt(label,seconds){
  const cues=[];
  for(let s=0;s<seconds;s+=15)cues.push(`${stamp(s)} --> ${stamp(Math.min(s+15,seconds))}\nSynthetic caption for ${label}.`);
  return Buffer.from(`WEBVTT\n\n${cues.join('\n\n')}\n`);
}
// Stand-in clip bytes for tests: unique per key, not a playable file.
export const placeholderClip=key=>Buffer.from(`synthetic clip ${key}\n`.repeat(64));

// Pure apart from hashing. `clipOf(key, seconds)` returns the bytes for a clip.
export function syntheticVideoCourse({version=videoVersion,clipOf=placeholderClip}={}){
  const files=[],clips=[];
  const media=(id,label,seconds,{transcript=true}={})=>{
    const key=`courses/${version}/${id}.mp4`,bytes=clipOf(key,seconds);
    clips.push({key,bytes,seconds});
    const captions={name:`${id}.vtt`,bytes:vtt(label,seconds)};
    files.push(captions);
    const out={clip:{key,sha256:sha256(bytes),size:bytes.length,duration:seconds},captions:{name:captions.name,sha256:sha256(captions.bytes)}};
    if(transcript){
      const text={name:`${id}.txt`,bytes:Buffer.from(`Synthetic transcript for ${label}. It contains no course text.\n`)};
      files.push(text);out.transcript={name:text.name,sha256:sha256(text.bytes)};
    }
    return out;
  };
  const steps=[{kind:'film',module:0,title:'Synthetic opening film',...media('film-opening','the opening film',filmSeconds),
    chapters:filmChapters.map((start,i)=>({start,title:`Synthetic chapter ${i+1}`}))}];
  const modules=ends.map((_,m)=>({title:`Synthetic module ${m+1}`}));
  ends.forEach((end,m)=>{
    for(let n=(m?ends[m-1]:0)+1;n<=end;n++)steps.push({kind:'lesson',module:m,title:`Synthetic lesson ${n}`,
      body:`Synthetic lesson ${n} of ${lessonCount}.`,...media(`lesson-${pad(n)}`,`lesson ${n}`,lessonSeconds)});
    for(let q=0;q<3;q++)steps.push({kind:'quiz',module:m,prompt:`Synthetic question ${m+1}.${q+1}`,
      choices:['Synthetic answer one','Synthetic answer two','Synthetic answer three'],answer:(m+q)%3,explanation:'Synthetic explanation.'});
  });
  steps.push({kind:'finish'});
  const manifest={format:manifestFormat,version,title:'Synthetic video course',assignment:{rule:'explicit'},modules,
    acknowledgments:['I understand this is a synthetic practice course.','I know nothing I enter in staging is a real record.'],steps};
  return {manifest,files,clips};
}

// Playable portrait H.264 clips for staging, made by ffmpeg with faststart.
// Returns a clipOf for syntheticVideoCourse, plus a cleanup.
export async function ffmpegClips({ffmpeg='ffmpeg'}={}){
  const work=await mkdtemp(join(tmpdir(),'synthetic-video-'));
  const cache=new Map();
  const make=async(key,seconds)=>{
    const out=join(work,key.replace(/\//g,'_'));
    await run(ffmpeg,['-hide_banner','-loglevel','error','-y','-f','lavfi','-i',`testsrc2=s=360x640:d=${seconds}:r=24`,
      '-f','lavfi','-i',`sine=frequency=330:duration=${seconds}`,'-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p',
      '-c:a','aac','-b:a','48k','-movflags','+faststart','-shortest',out]);
    return readFile(out);
  };
  return {
    // syntheticVideoCourse is synchronous, so clips are made first and looked up by key.
    async prepare(keys){for(const [key,seconds] of keys)cache.set(key,await make(key,seconds))},
    clipOf:key=>cache.get(key),
    cleanup:()=>rm(work,{recursive:true,force:true}),
  };
}
