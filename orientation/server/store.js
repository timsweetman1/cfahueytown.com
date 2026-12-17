import pg from 'pg';
import {readFile} from 'node:fs/promises';
import {databaseUrl} from './environment.js';
import {transaction} from './transaction.js';
export {transaction};
const schema = await readFile(new URL('./schema.sql',import.meta.url),'utf8');
const cycles = await readFile(new URL('./cycles.sql',import.meta.url),'utf8');
let pool;
let initialized;
export async function database() {
  pool ??= new pg.Pool({connectionString:databaseUrl(), max:3, idleTimeoutMillis:15000, connectionTimeoutMillis:8000});
  initialized ??= initialize(pool).catch(error => {initialized=undefined;throw error});
  await initialized;
  return pool;
}
// Lazy setup covers only the two original files, exactly as before. Everything
// after them is applied on purpose with `npm run db:migrate`.
export async function initialize(db) {
  const check=await db.query("SELECT to_regclass('orientation.recertifications') AS installed");
  if(check.rows[0].installed) return;
  await transaction(db,async client=>{
    await client.query("SELECT pg_advisory_xact_lock(61723091)");
    const existing=await client.query("SELECT to_regclass('orientation.mail_delivery') AS installed");
    if(!existing.rows[0].installed)await client.query(schema);
    await client.query(cycles);
  });
}
