import {test} from 'node:test';
import assert from 'node:assert/strict';
import {initialize} from '../server/store.js';
import {migrate,migrations} from '../server/migrate.js';
import {call,courseVersion,disposable,legacyDatabase,legacyTables,signIn,snapshot} from './support/fixtures.mjs';
import {memoryDatabase} from './support/disposable.mjs';
import {postgresSkip} from './support/postgres.mjs';

const engines=['pglite','postgres'];
const skipFor=engine=>engine==='postgres'?postgresSkip:false;
const ids=migrations.map(m=>m.id);
// Compare the three-digit prefix: '002-cycles' sorts after '002' as a string.
const number=id=>Number(id.slice(0,3));
const added=ids.filter(id=>number(id)>2);
const newTables=['environment','migrations','people','logins','grants','grant_revocations','commands',
  // D5: versioned courses.
  'course_versions','course_version_status','course_files','course_assignments',
  // D3: training records.
  'training_sources','training_versions','training_publications','training_shifts','training_assignments',
  'training_staff','training_staff_removals','training_observations','training_approvals','training_events',
  // D4: handoffs, With-trainee threads, staff channels, notifications and the sync log.
  'handoffs','handoff_events','shared_steps','threads','thread_messages','thread_reads',
  'channels','channel_messages','channel_reads','notification_jobs','digest_subscriptions','changes','sync_key','signup_requests','password_resets','manager_promotions'];
const learners=['maya@example.invalid','alex@example.invalid','jo@example.invalid','quiet@example.invalid'];

const ledger=async db=>(await db.query('SELECT id,recorded_only FROM orientation.migrations ORDER BY id')).rows;
const tables=async db=>(await db.query("SELECT tablename FROM pg_tables WHERE schemaname='orientation' ORDER BY 1")).rows.map(r=>r.tablename);
// What each learner's course looks like through the real handler.
async function courses(db,tokens){
  const out={};
  for(const email of learners){
    const {status,body}=await call(db,'course',{token:tokens[email]});
    assert.equal(status,200);
    out[email]={steps:body.steps.length,version:body.version,cycle:body.cycle,cycleKey:body.cycleKey,initial:body.initial,signoff:body.signoff};
  }
  return out;
}

test('the ledger lists the original files first, then numbered additive migrations',()=>{
  assert.deepEqual(ids.slice(0,2),['001-schema','002-cycles']);
  assert.deepEqual(added,[...added].sort());
  // Ranges by deliverable, so parallel PRs never collide: D1 003-009, D3 010-019,
  // D4 020-029, D5 030-039.
  assert(added.every(id=>number(id)>=3&&number(id)<=39));
  for(const m of migrations.filter(m=>added.includes(m.id))){
    // 031 relaxes only the training level constraints; legacy tables stay protected.
    const sql=m.id==='031-observation-retractions'?m.sql.replace('DROP NOT NULL','').replace('DROP CONSTRAINT training_observations_level_check',''):m.sql;
    assert.doesNotMatch(sql,/\bDROP\s|\bTRUNCATE\s+(?:TABLE\s+)?orientation\.|\bALTER\s+TABLE\s+orientation\.(accounts|sessions|limits|files|release|activity|completion_alerts|invitation_emails|mail_delivery|recertifications)\b/i,
      m.id+' must not change a table that existed at df4f00b');
    assert.doesNotMatch(m.sql,/\b(UPDATE|DELETE\s+FROM)\s+orientation\.(accounts|sessions|limits|files|release|activity|completion_alerts|invitation_emails|mail_delivery|recertifications)\b/i,
      m.id+' must not rewrite existing rows');
  }
});

for(const engine of engines){
  test(`an empty database migrates fully, and a second run applies nothing (${engine})`,{skip:skipFor(engine)},async t=>{
    const db=await disposable(t,engine);
    assert.deepEqual((await migrate(db)).map(r=>r.outcome),ids.map(()=>'applied'));
    assert.deepEqual(await ledger(db),ids.map(id=>({id,recorded_only:false})));
    assert.deepEqual(await tables(db),[...legacyTables,...newTables].sort());
    const before=await snapshot(db);
    assert.deepEqual((await migrate(db)).map(r=>r.outcome),ids.map(()=>'current'));
    assert.deepEqual(await snapshot(db),before);
    // Lazy setup sees an installed database and does nothing.
    await initialize(db);
    assert.deepEqual(await snapshot(db),before);
  });

  test(`a df4f00b-shaped database keeps every row byte-identical and course 2026-11-16.1 unchanged (${engine})`,{skip:skipFor(engine)},async t=>{
    const {db}=await legacyDatabase(t,{engine,mail:true});
    const tokens=Object.fromEntries(await Promise.all(learners.map(async email=>[email,await signIn(db,email)])));
    const before=await snapshot(db);
    const coursesBefore=await courses(db,tokens);
    assert.equal(coursesBefore['maya@example.invalid'].initial,61);
    assert.equal(coursesBefore['alex@example.invalid'].initial,20);
    assert.deepEqual([coursesBefore['jo@example.invalid'].cycle,coursesBefore['jo@example.invalid'].initial],[2,12]);
    assert(Object.values(coursesBefore).every(c=>c.steps===61&&c.version===courseVersion));

    // Today's lazy setup must not change a populated database either.
    await initialize(db);
    assert.deepEqual(await snapshot(db),before);
    assert(!(await tables(db)).includes('people'));

    const first=await migrate(db);
    assert.deepEqual(first,[{id:'001-schema',outcome:'recorded'},{id:'002-cycles',outcome:'recorded'},
      ...added.map(id=>({id,outcome:'applied'}))]);
    assert.deepEqual(await ledger(db),ids.map(id=>({id,recorded_only:number(id)<=2})));
    assert.deepEqual(await snapshot(db),before,'every pre-existing row, column and index is unchanged');
    // Recording schema.sql instead of running it means its alert backfill never re-ran:
    // the learner who finished without an alert still has none.
    assert.equal((await db.query("SELECT count(*)::int AS n FROM orientation.completion_alerts WHERE email='quiet@example.invalid'")).rows[0].n,0);
    assert.deepEqual(await courses(db,tokens),coursesBefore,'course 2026-11-16.1, its 61 steps and every learner position are unchanged');

    // One person per account, one open login each, and an owner grant per manager.
    const counts=(await db.query(`SELECT (SELECT count(*) FROM orientation.accounts)::int AS accounts,
      (SELECT count(*) FROM orientation.people)::int AS people,
      (SELECT count(*) FROM orientation.logins WHERE valid_until IS NULL)::int AS logins,
      (SELECT count(DISTINCT person_id) FROM orientation.logins)::int AS held`)).rows[0];
    assert.deepEqual(counts,{accounts:9,people:9,logins:9,held:9});
    const owners=(await db.query(`SELECT l.email FROM orientation.grants g JOIN orientation.logins l USING (person_id)
      WHERE g.role='owner' AND g.granted_by IS NULL ORDER BY 1`)).rows.map(r=>r.email);
    assert.deepEqual(owners,['owner@example.invalid','second.owner@example.invalid']);

    assert.deepEqual((await migrate(db)).map(r=>r.outcome),ids.map(()=>'current'));
    assert.deepEqual(await snapshot(db),before);
  });

  test(`an interrupted run leaves the ledger consistent and a rerun finishes (${engine})`,{skip:skipFor(engine)},async t=>{
    const {db}=await legacyDatabase(t,{engine});
    const before=await snapshot(db);
    // Stop at the boundary after 003 commits.
    const stop=new Error('interrupted');
    await assert.rejects(migrate(db,{afterEach:id=>{if(id==='003-people')throw stop}}),stop);
    assert.deepEqual((await ledger(db)).map(r=>r.id),['001-schema','002-cycles','003-people']);
    assert((await tables(db)).includes('people'));
    assert(!(await tables(db)).includes('grants'));

    // A failure inside a migration rolls back that migration and its ledger row together.
    const broken={id:'004-broken',checksum:'synthetic',sql:'CREATE TABLE orientation.half_done (x int); SELECT 1/0;'};
    await assert.rejects(migrate(db,{list:[...migrations.slice(0,3),broken]}),{code:'22012'});
    assert.deepEqual((await ledger(db)).map(r=>r.id),['001-schema','002-cycles','003-people']);
    assert(!(await tables(db)).includes('half_done'));

    assert.deepEqual((await migrate(db)).map(r=>r.outcome),ids.map(id=>number(id)<=3?'current':'applied'));
    assert.deepEqual((await ledger(db)).map(r=>r.id),ids);
    assert.deepEqual(await snapshot(db),before);
  });
}

test('a migration edited after it was applied is refused',async t=>{
  const db=await disposable(t);
  await migrate(db);
  const edited=migrations.map(m=>m.id==='003-people'?{...m,checksum:'0'.repeat(64)}:m);
  await assert.rejects(migrate(db,{list:edited}),{code:'ORIENTATION_SCHEMA',message:/003-people changed/});
});

test('migrate refuses a database without a staging or test marker and writes nothing',async t=>{
  const db=await memoryDatabase();
  t.after(()=>db.close());
  await initialize(db);
  const before=await snapshot(db);
  await assert.rejects(migrate(db),{code:'ORIENTATION_ENVIRONMENT'});
  assert.deepEqual(await snapshot(db),before);
  assert(!(await tables(db)).includes('migrations'));
});

test('new tables are append-only at the database level',async t=>{
  const {db}=await legacyDatabase(t,{migrated:true});
  const refused={code:'42501'};
  await assert.rejects(db.query('UPDATE orientation.people SET created_at=now()'),refused);
  await assert.rejects(db.query('DELETE FROM orientation.people'),refused);
  await assert.rejects(db.query('UPDATE orientation.grants SET reason=$1',['changed']),refused);
  await assert.rejects(db.query('DELETE FROM orientation.grants'),refused);
  await assert.rejects(db.query('TRUNCATE orientation.grants CASCADE'),refused);
  await assert.rejects(db.query('DELETE FROM orientation.logins'),refused);
  await assert.rejects(db.query("UPDATE orientation.logins SET email='other@example.invalid'"),refused);
});

test('two migrators racing on Postgres 16 apply each migration exactly once',{skip:postgresSkip},async t=>{
  const db=await disposable(t,'postgres');
  await initialize(db);
  const runs=await Promise.all([migrate(db),migrate(db),migrate(db)]);
  for(const id of ids){
    const applied=runs.flat().filter(r=>r.id===id&&r.outcome!=='current');
    assert.equal(applied.length,1,id);
  }
  assert.deepEqual((await ledger(db)).map(r=>r.id),ids);
});
