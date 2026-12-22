// npm run course:assign:production -- --email=<address> --version=<version> --confirm-host=<host>
//
// Pins one named person to a published course version on production, for
// someone invited before ORIENTATION_NEW_HIRE_VERSION was set. It never
// touches anyone else, and assigning the same version again writes nothing.
// The pin is logged with a reason (--reason, or the default below). It prints
// the version and whether a pin was written, never the address.
import {assignVersion,versionStatus} from '../server/course-versions.js';
import {hasVersions} from '../server/cycles.js';
import {normalize} from '../server/values.js';
import {flag,runProductionTool} from './production-database.mjs';

const refuse=message=>{throw Object.assign(new Error(message),{code:'ORIENTATION_ENVIRONMENT'})};

await runProductionTool('Assigning',async({connect,argv})=>{
  const email=normalize(flag(argv,'email'));
  const version=flag(argv,'version')?.trim();
  const reason=flag(argv,'reason')||'Assigned by hand from the production tool';
  if(!email||!version)refuse('Add --email=<address> and --version=<course version>.');
  const db=connect();
  if(!await hasVersions(db))refuse('Production has no course versions yet. Run npm run db:migrate:production first.');
  const status=await versionStatus(db,version);
  if(status!=='published')refuse(status?`That version is ${status}. Only a published version is assigned on production.`:'No course version has that name.');
  const {rows:[person]}=await db.query(`SELECT l.person_id FROM orientation.logins l JOIN orientation.accounts a USING(email)
    WHERE l.email=$1 AND l.valid_until IS NULL AND a.active AND NOT a.manager`,[email]);
  if(!person)refuse('No active learner signs in with that address.');
  const {written}=await assignVersion(db,{personId:person.person_id,version,reason});
  console.log(JSON.stringify({version,pinned:written}));
});
