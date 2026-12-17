import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

// The production revision this build must not change behavior against.
export const baselineCommit='df4f00ba668fe839d366a2916b169acb1c5355d6';
const root=fileURLToPath(new URL('../../../',import.meta.url));

function available(){
  try{
    execFileSync('git',['cat-file','-e',baselineCommit+'^{commit}'],{cwd:root,stdio:'ignore'});
    return true;
  }catch{return false}
}
// CI checks out full history, so there a missing baseline is a failure, never a skip.
export const baselineSkip=available()?false:process.env.CI
  ?(()=>{throw new Error(`Baseline ${baselineCommit} is missing. Check out full history (fetch-depth: 0).`)})()
  :'Baseline commit '+baselineCommit.slice(0,7)+' is not in this clone';

// df4f00b's handler and mail worker functions, extracted from git into a temporary
// directory outside the checkout and loaded beside this build's. Only server code
// is extracted; it shares this checkout's node_modules.
export async function loadBaseline(t){
  const dir=mkdtempSync(join(tmpdir(),'orientation-baseline-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const archive=join(dir,'baseline.tar');
  execFileSync('git',['archive','--format=tar','-o',archive,baselineCommit,'package.json','api','orientation/server'],{cwd:root});
  execFileSync('tar',['-xf',archive,'-C',dir]);
  symlinkSync(join(root,'node_modules'),join(dir,'node_modules'),'dir');
  const load=path=>import(pathToFileURL(join(dir,path)).href);
  const [{handle},alerts]=await Promise.all([load('api/orientation.js'),load('orientation/server/alerts.js')]);
  return {handle,alerts};
}
