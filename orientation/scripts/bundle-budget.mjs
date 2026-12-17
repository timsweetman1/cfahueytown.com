import {readFile} from 'node:fs/promises';
import {gzipSync} from 'node:zlib';
const {outputs}=JSON.parse(await readFile('public/orientation-ui/meta.json','utf8'));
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
const budget=72499;
const bytes=await size('public/orientation-ui/app.js');
console.log(`Learner JavaScript gzip: ${bytes} / ${budget} bytes (${visited.size} files)`);
if(bytes>budget)process.exitCode=1;
