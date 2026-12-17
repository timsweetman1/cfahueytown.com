// Shared by every database tool (db:migrate now, db:seed in D2). The URL comes
// only from ORIENTATION_DATABASE_URL, outside production, and the database must
// be marked staging or test before `fn` sees it.
import pg from 'pg';
import {requireDisposable,toolDatabaseUrl} from '../server/environment.js';

export async function runTool(name,fn){
  let pool;
  try{
    pool=new pg.Pool({connectionString:toolDatabaseUrl(),max:1,connectionTimeoutMillis:8000});
    await requireDisposable(pool);
    await fn(pool);
  }catch(error){
    // Our own refusals are written for people. Anything else logs only its code,
    // so a connection error can never print a URL or a credential.
    const ours=['ORIENTATION_ENVIRONMENT','ORIENTATION_SCHEMA'].includes(error.code);
    console.error(ours?error.message:`${name} failed: ${error.code||error.name}`);
    process.exitCode=1;
  }finally{await pool?.end()}
}
