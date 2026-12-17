// The staging seed behind `npm run db:seed`. Every step is written to be run
// again: rows are inserted only when missing, so a second run writes nothing.
// D3 and D5 add their own steps after these.
import {requireDisposable} from '../orientation/server/environment.js';
import {migrations} from '../orientation/server/migrate.js';
import {stagingSchema} from '../orientation/server/staging.js';
import {transaction} from '../orientation/server/transaction.js';
import {version} from '../orientation/server/course.js';
import {ensureObjects,lessonFiles} from './media.mjs';
import {stagingPeople,syntheticCourse} from './synthetic.mjs';

// Seeds serialize with each other, apart from the migration and course locks.
const seedLock=61723094;
function schemaError(message){const error=new Error(message);error.code='ORIENTATION_SCHEMA';return error}

async function requireMigrated(db){
  const {rows:[ledger]}=await db.query("SELECT to_regclass('orientation.migrations') IS NOT NULL AS present");
  const applied=new Set(ledger.present?(await db.query('SELECT id FROM orientation.migrations')).rows.map(row=>row.id):[]);
  const pending=migrations.filter(m=>!applied.has(m.id));
  if(pending.length)throw schemaError(`Run npm run db:migrate first. ${pending.length} migration${pending.length>1?'s are':' is'} not applied.`);
}

async function seedPeople(client){
  let accounts=0,grants=0;
  for(const person of stagingPeople){
    // A new account becomes a new person, and a manager account gets its owner
    // grant, through the triggers D1 added. Nothing here bypasses them.
    accounts+=(await client.query(`INSERT INTO orientation.accounts(email,manager,display_name) VALUES ($1,$2,$3)
      ON CONFLICT (email) DO NOTHING`,[person.email,!!person.manager,person.name])).rowCount;
  }
  const owner=(await client.query(`SELECT person_id FROM orientation.logins WHERE email=$1 AND valid_until IS NULL`,
    [stagingPeople.find(p=>p.role==='owner').email])).rows[0];
  if(!owner)throw schemaError('The staging owner has no open login.');
  for(const {email,grant} of stagingPeople.filter(p=>p.grant)){
    grants+=(await client.query(`INSERT INTO orientation.grants(person_id,role,scope_kind,scope_key,granted_by,reason)
      SELECT l.person_id,$2,$3,$4,$5,'Staging seed' FROM orientation.logins l
      WHERE l.email=$1 AND l.valid_until IS NULL AND NOT EXISTS (SELECT 1 FROM orientation.active_grants g
        WHERE g.person_id=l.person_id AND g.role=$2 AND g.scope_kind=$3 AND g.scope_key=$4)`,
      [email,grant.role,grant.scope.kind,grant.scope.key,owner.person_id])).rowCount;
  }
  let roles=0;
  for(const [position,person] of stagingPeople.entries()){
    roles+=(await client.query(`INSERT INTO staging.role_logins AS r(email,label,role,summary,position) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (email) DO UPDATE SET label=excluded.label,role=excluded.role,summary=excluded.summary,position=excluded.position
      WHERE (r.label,r.role,r.summary,r.position) IS DISTINCT FROM (excluded.label,excluded.role,excluded.summary,excluded.position)`,
      [person.email,person.label,person.role,person.summary,position])).rowCount;
  }
  return {accounts,grants,roles};
}

// The synthetic course goes in through the same tables the real import fills,
// so the existing course and media ops serve it unchanged.
async function seedCourse(client){
  const {slides,assessment}=syntheticCourse();
  const files=[['course.json',Buffer.from(JSON.stringify(slides))],['assessment.json',Buffer.from(JSON.stringify(assessment))],...lessonFiles()];
  let written=0;
  for(const [name,bytes] of files){
    written+=(await client.query('INSERT INTO orientation.files VALUES ($1,$2) ON CONFLICT (name) DO NOTHING',[name,bytes])).rowCount;
  }
  const release=(await client.query('INSERT INTO orientation.release(version) VALUES ($1) ON CONFLICT (version) DO NOTHING',[version])).rowCount;
  return {files:written,release};
}

export async function seed(db,{store,clips=true,ffmpeg,log=()=>{}}={}){
  await requireDisposable(db);
  await requireMigrated(db);
  const written=await transaction(db,async client=>{
    await client.query(`SELECT pg_advisory_xact_lock(${seedLock})`);
    await client.query(stagingSchema);
    return {...await seedPeople(client),...await seedCourse(client)};
  });
  const objects=store?await ensureObjects(store,{clips,ffmpeg,log}):null;
  return {...written,objects};
}
