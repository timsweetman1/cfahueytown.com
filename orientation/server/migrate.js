import {createHash} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {requireConfirmedProduction,requireDisposable} from './environment.js';
import {forgetSchema} from './persons.js';
import {transaction} from './transaction.js';

const here=new URL('./',import.meta.url);
// Shared with initialize(), so lazy setup and migrations never interleave.
const lock=61723091;
const checksum=sql=>createHash('sha256').update(sql.replace(/\r\n/g,'\n')).digest('hex');
const ledger=`CREATE SCHEMA IF NOT EXISTS orientation;
CREATE TABLE IF NOT EXISTS orientation.migrations (
  id text PRIMARY KEY, checksum text NOT NULL,
  recorded_only boolean NOT NULL DEFAULT false,
  applied_at timestamptz NOT NULL DEFAULT now()
);`;
// The two original files. A database that already has their tables records them
// as applied without running them: schema.sql would otherwise re-run its alert backfill.
const original=[
  {id:'001-schema',file:'schema.sql',installed:'orientation.mail_delivery'},
  {id:'002-cycles',file:'cycles.sql',installed:'orientation.recertifications'},
];

function schemaError(message){const error=new Error(message);error.code='ORIENTATION_SCHEMA';return error}

export async function loadMigrations(directory=new URL('./migrations/',here)){
  const names=(await readdir(directory)).filter(name=>name.endsWith('.sql')).sort();
  for(const name of names){
    if(!/^\d{3}-[a-z0-9-]+\.sql$/.test(name)||name.slice(0,3)<='002')throw schemaError('Unexpected migration file name: '+name);
  }
  const numbers=names.map(name=>name.slice(0,3));
  if(new Set(numbers).size!==numbers.length)throw schemaError('Two migration files share a number.');
  const base=await Promise.all(original.map(async m=>({...m,sql:await readFile(new URL(m.file,here),'utf8')})));
  const added=await Promise.all(names.map(async name=>({id:name.slice(0,-4),sql:await readFile(new URL(name,directory),'utf8')})));
  return [...base,...added].map(m=>({...m,checksum:checksum(m.sql)}));
}
export const migrations=await loadMigrations();

// Each migration commits together with its ledger row, so an interrupted run
// leaves the ledger matching the schema and a rerun picks up where it stopped.
// `afterEach` runs after each commit; tests use it to interrupt at that boundary.
// `production` is a target from productionToolTarget (db:migrate:production);
// without one the database must be marked staging or test, as always.
export async function migrate(db,{list=migrations,afterEach,production}={}){
  if(production!==undefined)requireConfirmedProduction(production);
  else await requireDisposable(db);
  const results=[];
  for(const m of list){
    const outcome=await transaction(db,async client=>{
      await client.query(`SELECT pg_advisory_xact_lock(${lock})`);
      await client.query(ledger);
      const prior=(await client.query('SELECT checksum FROM orientation.migrations WHERE id=$1',[m.id])).rows[0];
      if(prior){
        if(prior.checksum!==m.checksum)throw schemaError(`Migration ${m.id} changed after it was applied. Add a new migration instead.`);
        return 'current';
      }
      const present=m.installed&&(await client.query('SELECT to_regclass($1::text) IS NOT NULL AS present',[m.installed])).rows[0].present;
      if(!present)await client.query(m.sql);
      await client.query('INSERT INTO orientation.migrations(id,checksum,recorded_only) VALUES ($1,$2,$3)',[m.id,m.checksum,!!present]);
      return present?'recorded':'applied';
    });
    results.push({id:m.id,outcome});
    if(outcome!=='current'){forgetSchema();await afterEach?.(m.id,outcome);}
  }
  return results;
}
