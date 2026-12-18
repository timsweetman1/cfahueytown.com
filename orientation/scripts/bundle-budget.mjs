import {readFile} from 'node:fs/promises';
import {gzipSync} from 'node:zlib';
const {outputs}=JSON.parse(await readFile('public/orientation-ui/meta.json','utf8'));
// Count the actual bootstrap, React, router AND selected player with every
// static dependency, even though the player is now chosen asynchronously.
const budget=72000;
for(const player of ['video-course.tsx','course.tsx']){
  const visited=new Set();
  async function size(path){
    if(visited.has(path))return 0;
    visited.add(path);
    if(!outputs[path])throw Error('Missing build metadata for '+path);
    let bytes=gzipSync(await readFile(path)).length;
    for(const dependency of outputs[path].imports){
      if(dependency.kind==='dynamic-import')continue;
      if(dependency.external)throw Error('Unbudgeted external import: '+dependency.path);
      bytes+=await size(dependency.path);
    }
    return bytes;
  }
  let bytes=0;
  for(const file of ['boot.ts','main.tsx',player]){
    const path=Object.keys(outputs).find(p=>outputs[p].entryPoint==='orientation/ui/'+file);
    bytes+=await size(path);
  }
  for(const path of visited){
    if(Object.keys(outputs[path].inputs).some(name=>/^orientation\/ui\/(staff\/|owner\.|admin\.|records\.)/.test(name)))
      throw Error('Staff module in learner bundle: '+path);
  }
  console.log(`Learner JavaScript gzip (${player}): ${bytes} / ${budget} bytes (${visited.size} files)`);
  if(bytes>budget)process.exitCode=1;
}
