// Generated stand-ins for course media, built in memory so no media file ever
// enters git. Each is the smallest valid file of its kind that a browser plays
// or shows: silent MP3 audio, a solid-colour lossless WebP, WebVTT captions and,
// where ffmpeg is installed, a short portrait H.264 clip.
import {execFile} from 'node:child_process';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {lessonCount,pad} from './synthetic.mjs';

// MPEG-1 Layer III, 128 kbit/s, 44.1 kHz, mono. A frame whose side information
// is all zero carries no audio data, so it decodes as 26 ms of silence.
const frameHeader=[0xff,0xfb,0x90,0xc0];
const frameBytes=417;
export function silentMp3(seconds=1){
  const frames=Math.ceil(seconds*44100/1152);
  const out=Buffer.alloc(frames*frameBytes);
  for(let i=0;i<frames;i++)out.set(frameHeader,i*frameBytes);
  return out;
}

// Least-significant-bit-first writer, as VP8L packs its fields.
function bitWriter(){
  const bytes=[];let bit=0;
  return {
    write(value,count){
      for(let i=0;i<count;i++){
        if(bit%8===0)bytes.push(0);
        if((value>>i)&1)bytes[bytes.length-1]|=1<<(bit%8);
        bit++;
      }
    },
    bytes:()=>Buffer.from(bytes),
  };
}
// A lossless WebP of one colour. Every prefix code has a single symbol, so each
// pixel costs zero bits and the file is a few dozen bytes at any size.
export function solidWebp(width,height,[r,g,b]){
  const bits=bitWriter();
  bits.write(0x2f,8);
  bits.write(width-1,14);bits.write(height-1,14);
  bits.write(0,1);bits.write(0,3);
  bits.write(0,1); // no transforms
  bits.write(0,1); // no colour cache
  bits.write(0,1); // no meta prefix codes
  // Green, red, blue, alpha, distance: simple codes with one 8-bit symbol each.
  for(const symbol of [g,r,b,255,0]){bits.write(1,1);bits.write(0,1);bits.write(1,1);bits.write(symbol,8);}
  const data=bits.bytes();
  const chunk=Buffer.concat([Buffer.from('VP8L'),u32(data.length),data,data.length%2?Buffer.alloc(1):Buffer.alloc(0)]);
  return Buffer.concat([Buffer.from('RIFF'),u32(4+chunk.length),Buffer.from('WEBP'),chunk]);
}
function u32(n){const b=Buffer.alloc(4);b.writeUInt32LE(n);return b}

// Site tokens, one per module, so a reviewer can tell lessons apart at a glance.
const moduleColours=[[0xfa,0xf9,0xf7],[0xf5,0xf1,0xeb],[0xe5,0x16,0x36],[0xc0,0x12,0x30],[0x2d,0x29,0x26],[0x3d,0x39,0x35]];
const moduleEnds=[6,15,24,28,35,42];
export const moduleOf=lesson=>moduleEnds.findIndex(end=>lesson<=end);

export function captions(lesson,seconds=2){
  const end=`00:00:${String(seconds).padStart(2,'0')}.000`;
  return Buffer.from(`WEBVTT\n\n00:00:00.000 --> ${end}\nSynthetic caption for lesson ${lesson}.\n`);
}

// The files the existing media op serves for each lesson.
export function lessonFiles(){
  return Array.from({length:lessonCount},(_,i)=>{
    const n=i+1;
    return [[`slide-${pad(n)}.mp3`,silentMp3(1)],[`slide-${pad(n)}.webp`,solidWebp(1280,720,moduleColours[moduleOf(n)])]];
  }).flat();
}

export const clipKey=lesson=>`synthetic/clips/lesson-${pad(lesson)}.mp4`;
export const captionKey=lesson=>`synthetic/captions/lesson-${pad(lesson)}.vtt`;
const run=promisify(execFile);

// Puts captions and clips for every lesson into the object store, skipping keys
// that are already there. Clips need ffmpeg; without it only captions are written.
// Tests pass clips:false, since a clip takes ffmpeg a moment to encode.
export async function ensureObjects(store,{clips=true,ffmpeg='ffmpeg',log=()=>{}}={}){
  let captionsWritten=0,clipsWritten=0,clipsSkipped=!clips;
  for(let n=1;n<=lessonCount;n++){
    if(!await store.has(captionKey(n))){await store.put(captionKey(n),captions(n));captionsWritten++;}
  }
  if(!clips)return {captionsWritten,clipsWritten,clipsSkipped};
  const work=await mkdtemp(join(tmpdir(),'staging-clips-'));
  try{
    for(let n=1;n<=lessonCount;n++){
      if(await store.has(clipKey(n)))continue;
      const out=join(work,`lesson-${pad(n)}.mp4`);
      const [r,g,b]=moduleColours[moduleOf(n)];
      const colour='0x'+[r,g,b].map(v=>v.toString(16).padStart(2,'0')).join('');
      try{
        await run(ffmpeg,['-hide_banner','-loglevel','error','-y',
          '-f','lavfi','-i',`color=c=${colour}:s=360x640:d=2:r=24`,
          '-f','lavfi','-i','sine=frequency=440:duration=2',
          '-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p','-c:a','aac','-b:a','64k',
          '-movflags','+faststart','-shortest',out]);
      }catch(error){
        if(error.code!=='ENOENT')throw error;
        clipsSkipped=true;
        log('ffmpeg is not installed, so synthetic clips were skipped. Captions are in place.');
        break;
      }
      await store.put(clipKey(n),await readFile(out));
      clipsWritten++;
    }
  }finally{await rm(work,{recursive:true,force:true})}
  return {captionsWritten,clipsWritten,clipsSkipped};
}
