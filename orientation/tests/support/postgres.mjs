import pg from 'pg';
import {randomBytes} from 'node:crypto';
import {markDisposable} from './disposable.mjs';

// Real multi-connection Postgres 16 for races and the migrate CLI. CI provides a
// throwaway server; locally, point ORIENTATION_TEST_POSTGRES_URL at one. Each
// call makes a brand-new database, marks it `test`, and drops it afterwards.
const server=process.env.ORIENTATION_TEST_POSTGRES_URL;
const required=process.env.ORIENTATION_TEST_POSTGRES_REQUIRED==='1';
// In CI a missing server is a failure, never a skip.
export const postgresSkip=server?false:required
  ?(()=>{throw new Error('ORIENTATION_TEST_POSTGRES_URL is required in CI.')})()
  :'Set ORIENTATION_TEST_POSTGRES_URL to run the Postgres 16 tests';

export async function freshPostgres(t,{mark=true}={}){
  const name='orientation_test_'+randomBytes(6).toString('hex');
  const admin=new pg.Client({connectionString:server});
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const url=new URL(server);url.pathname='/'+name;
  const pool=new pg.Pool({connectionString:url.href,max:8});
  // pool.end() resolves once each client has sent its goodbye, not once the
  // server has closed the session. A force-drop in that gap kills a live
  // backend, whose FATAL reaches the pool as an uncaught error. So wait for
  // every socket to close, then drop without FORCE: a connection that is still
  // open fails this cleanup by name instead of being killed silently.
  const closed=[];
  pool.on('connect',client=>closed.push(new Promise(resolve=>client.connection.once('end',resolve))));
  t.after(async()=>{
    await pool.end();
    await Promise.all(closed);
    const cleanup=new pg.Client({connectionString:server});
    await cleanup.connect();
    // `name` is this call's own random database; nothing else is ever dropped.
    await cleanup.query(`DROP DATABASE IF EXISTS ${name}`);
    await cleanup.end();
  });
  if(mark)await markDisposable(pool);
  return {pool,url:url.href};
}
