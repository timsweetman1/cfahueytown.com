// Writes an import plan (template-plan.js) to the template tables, and lets an
// owner publish drafts. A reimport that changes nothing writes nothing, and every
// change is a new immutable version. Every version starts as a draft.
import {randomUUID} from 'node:crypto';
import {bodyHash,diffImport,summarize} from './template-plan.js';
import {transaction} from './transaction.js';
import {reasonText,requireValue} from './values.js';

// Imports serialize with each other; distinct from the migration and seed locks.
const importLock=61723095;

const latestFor=(client,board)=>client.query(`SELECT import_id,kind,namespace,key,version,body,body_hash,retired
  FROM orientation.training_latest WHERE board=$1`,[board]).then(r=>r.rows);
const keysInUse=client=>client.query("SELECT kind,key FROM orientation.training_sources WHERE key IS NOT NULL").then(r=>r.rows);

// Dry run: what an import would do, without writing. Safe to print.
export async function previewImport(db,plan){
  return {board:plan.board,counts:plan.counts,...summarize(diffImport(plan,await latestFor(db,plan.board),await keysInUse(db)))};
}

export const importTemplates=(db,plan)=>transaction(db,client=>writePlan(client,plan));

// Inside the caller's transaction (the staging seed runs it inside its own).
export async function writePlan(client,plan){
  await client.query('SELECT pg_advisory_xact_lock($1)',[importLock]);
  const changes=diffImport(plan,await latestFor(client,plan.board),await keysInUse(client));
  const runId=randomUUID();
  let written=0;
  for(const change of changes){
    if(change.action==='unchanged')continue;
    const {object}=change;
    if(change.action==='create'){
      await client.query('INSERT INTO orientation.training_sources(import_id,kind,board,namespace,key) VALUES ($1,$2,$3,$4,$5)',
        [object.importId,object.kind,plan.board,object.namespace,change.key]);
    }
    for(const [i,body] of change.versions.entries()){
      await client.query(`INSERT INTO orientation.training_versions(import_id,version,body,body_hash,run_id) VALUES ($1,$2,$3,$4,$5)`,
        [object.importId,(change.from??0)+i+1,JSON.stringify(body),bodyHash(body),runId]);
      written++;
    }
  }
  return {board:plan.board,counts:plan.counts,written,...summarize(changes)};
}

// Owner only (checked by the caller inside this transaction). Publishes the newest
// version of each named object, or of every object on `board` still in draft.
export async function publishTemplates(client,{personId,board,importIds,reason}){
  const text=reasonText(reason);
  requireValue(typeof board==='string'||Array.isArray(importIds),400,'Choose a board or the templates to publish.');
  const {rows}=await client.query(`INSERT INTO orientation.training_publications(version_id,published_by,reason)
    SELECT l.version_id,$3,$4 FROM orientation.training_latest l
    WHERE NOT l.published AND l.namespace='training' AND ($1::text IS NULL OR l.board=$1) AND ($2::text[] IS NULL OR l.import_id=ANY($2))
    ORDER BY l.import_id ON CONFLICT (version_id) DO NOTHING RETURNING version_id`,
    [board??null,Array.isArray(importIds)?importIds:null,personId,text]);
  return {published:rows.length};
}

// Owner view of every imported object's newest version, restricted ones included.
export async function templateStatus(client){
  const {rows}=await client.query(`SELECT board,kind,namespace,count(*)::int AS objects,
      count(*) FILTER (WHERE published)::int AS published,count(*) FILTER (WHERE retired)::int AS retired
    FROM orientation.training_latest GROUP BY board,kind,namespace ORDER BY board,kind,namespace`);
  return {objects:rows};
}
