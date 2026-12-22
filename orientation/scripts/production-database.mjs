// Shared by the production tools (db:migrate:production, course:load:production,
// course:assign:production). Each one is a deliberate, one-off run from a
// person's own terminal against ORIENTATION_PRODUCTION_DATABASE_URL, confirmed
// with --confirm-host. Nothing here reads ORIENTATION_DATABASE_URL, DATABASE_URL
// or POSTGRES_URL, so a staging setting can never point a production tool, and
// a production setting can never reach db:migrate or db:seed.
import pg from 'pg';
import {productionToolTarget} from '../server/environment.js';

const ours=['ORIENTATION_ENVIRONMENT','ORIENTATION_SCHEMA','ORIENTATION_SOURCE','ORIENTATION_MANIFEST','ORIENTATION_COURSE_VERSION'];

// Pure: the one line a failure prints. Our refusals and request errors are
// written for people; any path in them is masked. Anything else prints only its
// code, so a connection error can never print a URL, a credential or course text.
export function failureLine(name,error){
  if(ours.includes(error.code)||error.status)return String(error.message).replace(/\/[^\s]*/g,'<path>');
  return `${name} failed: ${error.code||error.name}`;
}

// The value of --name=value, or undefined. A flag given twice is refused.
export function flag(argv,name){
  const given=argv.filter(arg=>arg.startsWith(`--${name}=`));
  if(given.length>1)throw Object.assign(new Error(`Give --${name} once.`),{code:'ORIENTATION_ENVIRONMENT'});
  return given[0]?.slice(name.length+3);
}

// Confirms the target before `fn` runs. `fn` gets the target and `connect()`,
// which opens the pool on first use, so checks that need no database (a missing
// folder or token) refuse before any connection is made.
export async function runProductionTool(name,fn,{env=process.env,argv=process.argv.slice(2)}={}){
  let pool;
  try{
    const target=productionToolTarget(env,argv);
    const connect=()=>pool??=new pg.Pool({connectionString:target.url,max:2,connectionTimeoutMillis:15000});
    await fn({target,connect,argv});
  }catch(error){
    console.error(failureLine(name,error));
    process.exitCode=1;
  }finally{await pool?.end()}
}
