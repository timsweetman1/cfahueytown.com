// ffprobe and ffmpeg for the course loaders, injected into buildPrivateCourse
// so its tests can drive it with a synthetic tree instead.
import {execFile} from 'node:child_process';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';

const run=promisify(execFile);
// A clip's duration in seconds.
export const probe=async path=>Number((await run('ffprobe',['-v','error','-show_entries','format=duration','-of','csv=p=0',path])).stdout);
// Moves the index to the front without re-encoding, so every frame stays as it was.
export async function remux(path){
  const work=await mkdtemp(join(tmpdir(),'course-remux-'));
  try{
    const out=join(work,'clip.mp4');
    await run('ffmpeg',['-hide_banner','-loglevel','error','-y','-i',path,'-c','copy','-movflags','+faststart',out]);
    return await readFile(out);
  }finally{await rm(work,{recursive:true,force:true})}
}
