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
// Self-imposed guardrail on the learner's first download (gzip of app.js plus its static imports).
// Set at 72,499 in PR #15; raised to 80,000 on 2026-12-18 (Tim's decision) to leave room for the
// Stories-style phone player. About 8 KB more on first load is small next to one video clip.
// Keep staff/owner/admin screens lazy-loaded so they stay outside this number.
const budget=80000;
const bytes=await size('public/orientation-ui/app.js');
console.log(`Learner JavaScript gzip: ${bytes} / ${budget} bytes (${visited.size} files)`);
if(bytes>budget)process.exitCode=1;
