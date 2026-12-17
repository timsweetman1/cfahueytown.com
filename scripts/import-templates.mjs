// npm run db:import-templates -- [--dry-run] (--synthetic | --templates=<file> --map=<file> --decisions=<file>)
//
// Imports reviewed training templates into the database named by
// ORIENTATION_DATABASE_URL, only when it is marked staging or test (the same
// guarded runner as db:migrate). Every object lands as a draft; an owner
// publishes it. --dry-run prints what would change and writes nothing.
//
// The real board snapshot and the owner's decisions file are private: they must
// be outside the checkout, and this script prints only counts and shortened
// keys, never a title.
import {readFile} from 'node:fs/promises';
import {parseArgs} from 'node:util';
import {planImport} from '../orientation/server/template-plan.js';
import {importTemplates,previewImport} from '../orientation/server/templates.js';
import {runTool} from '../orientation/scripts/tool-database.mjs';
import {requireOutsideCheckout} from '../staging/paths.mjs';
import {syntheticBoard} from '../staging/synthetic-board.mjs';

const {values}=parseArgs({options:{'dry-run':{type:'boolean'},synthetic:{type:'boolean'},
  templates:{type:'string'},map:{type:'string'},decisions:{type:'string'}}});

async function sources(){
  if(values.synthetic)return syntheticBoard();
  const files=['templates','map','decisions'];
  const missing=files.filter(name=>!values[name]);
  if(missing.length)throw Object.assign(new Error(`Pass --synthetic, or all of --templates, --map and --decisions (missing ${missing.join(', ')}).`),
    {code:'ORIENTATION_IMPORT'});
  const read=async name=>JSON.parse(await readFile(requireOutsideCheckout(values[name],'--'+name),'utf8'));
  return Object.fromEntries(await Promise.all(files.map(async name=>[name,await read(name)])));
}

await runTool('Template import',async db=>{
  let plan;
  try{plan=planImport(await sources())}catch(error){
    // Planning errors name keys and counts only. Anything else (a JSON parse
    // error, say) could quote the file, so only its kind is printed.
    if(['ORIENTATION_IMPORT','ORIENTATION_ENVIRONMENT'].includes(error.code)){console.error(error.message);process.exitCode=1;return}
    console.error(`Template import failed: ${error.code||error.name}`);process.exitCode=1;return;
  }
  const result=values['dry-run']?await previewImport(db,plan):await importTemplates(db,plan);
  console.log(JSON.stringify({dryRun:!!values['dry-run'],...result},null,1));
});
