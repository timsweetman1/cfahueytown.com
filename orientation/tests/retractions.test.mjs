import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {migrate,migrations} from '../server/migrate.js';
import {progress} from '../server/training-rules.js';
import {legacyDatabase} from './support/fixtures.mjs';
import {seedTraining} from '../../staging/training-seed.mjs';
import {stagingPeople} from '../../staging/synthetic.mjs';
import {count,observe,read,steps,trainingDatabase,write} from './support/training.mjs';

test('effective evidence excludes a retraction and its target, restoring the previous level',()=>{
 const sections=[{steps:[{key:'a'}]}],first={id:'1',step:'a',level:1,observedAt:'2026-12-17T10:00:00Z'};
 const later={...first,id:'2',level:3,observedAt:'2026-12-17T11:00:00Z'};
 const undo={...later,id:'3',level:null,corrects:'2'};
 assert.equal(progress(sections,[first,later,undo]).steps[0].latest.id,'1');
 assert.equal(progress(sections,[later,undo]).steps[0].status,'awaiting');
 assert.equal(progress(sections,[later,undo]).ready,false);
});

for(const engine of ['pglite','postgres']){
 test(`retractions restore state, preserve history, replay once, and enforce access (${engine})`,async t=>{
  const {db,tokens,assignments}=await trainingDatabase(t,{engine});
  const id=assignments.shakes,step=steps.shakes[0];
  const tap=async(level,extra={})=>{
   const result=await observe(db,tokens.alex,id,step,level,extra);
   assert.equal(result.status,200,result.body.error);return result.body.observation;
  };
  const undo=(corrects,extra={},token=tokens.alex)=>write(db,token,'observe',{assignmentId:id,step,undo:true,corrects,...extra});
  const first=await tap(3),commandId=randomUUID();
  for(const [token,status] of [[tokens.sam,404],[tokens.maya,403],[tokens.jo,403]])
   assert.equal((await undo(first.id,{},token)).status,status);
  for(const extra of [{corrects:null},{level:1},{seen:'Synthetic note'},{toRepeat:'Synthetic repeat'},{nextOwner:randomUUID()},{dueShift:randomUUID()}])
   assert.equal((await undo(first.id,extra)).status,400);
  const result=await undo(first.id,{commandId});
  assert.equal(result.status,200,result.body.error);
  assert.deepEqual([result.body.observation.level,result.body.observation.levelName,result.body.observation.retracted],[null,null,true]);
  assert.deepEqual((await undo(first.id,{commandId})).body,result.body);
  assert.equal(await count(db,'training_observations'),2);
  assert.equal((await undo(first.id)).status,409);
  assert.equal((await undo(result.body.observation.id)).status,409);
  let a=(await read(db,tokens.alex,'assignment',{id})).body.assignment;
  assert.equal(a.sections[0].steps[0].status,'awaiting');
  assert.equal(a.lastObservedAt,null);
  assert.equal(a.observations.find(o=>o.id===first.id).corrected,true);
  assert.equal(a.observations.find(o=>o.id===result.body.observation.id).retracted,true);
  const prior=await tap(1,{observedAt:new Date(Date.now()-1000).toISOString()});
  const later=await tap(3);
  assert.equal((await undo(later.id,{},tokens.riley)).status,200);
  a=(await read(db,tokens.alex,'assignment',{id})).body.assignment;
  assert.equal(a.sections[0].steps[0].level,prior.level);
  for(const key of steps.shakes.slice(1))assert.equal((await observe(db,tokens.alex,id,key,3)).status,200);
  const approve=()=>write(db,tokens.riley,'approve',{assignmentId:id,expectedRev:a.rev,reason:'Synthetic approval'});
  assert.equal((await approve()).status,409);
  const final=await tap(3);
  assert.equal((await approve()).status,200);
  assert.equal((await undo(final.id)).status,409);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM orientation.training_effective_observations WHERE level IS NULL')).rows[0].n,0);
  assert.ok((await db.query("SELECT 1 FROM orientation.changes WHERE audience='progress' AND assignment_id=$1",[id])).rowCount>0);
 });

 test(`031 preserves populated training rows and rejects malformed retractions (${engine})`,async t=>{
  const {db}=await legacyDatabase(t,{engine});
  await migrate(db,{list:migrations.filter(m=>m.id<'031')});
  for(const p of stagingPeople)await db.query('INSERT INTO orientation.accounts(email,manager,display_name) VALUES ($1,$2,$3) ON CONFLICT (email) DO NOTHING',
   [p.email,!!p.manager,p.name]);
  await seedTraining(db);
  const {rows:[a]}=await db.query('SELECT * FROM orientation.training_assignments LIMIT 1');
  const {rows:[s]}=await db.query('SELECT person_id FROM orientation.training_current_staff WHERE assignment_id=$1 LIMIT 1',[a.id]);
  const {rows:[v]}=await db.query('SELECT body FROM orientation.training_versions WHERE id=$1',[a.version_id]);
  const step=v.body.sections[0].steps[0].key;
  const insert=(level,corrects=null,seen=null,toRepeat=null,nextOwner=null,dueShift=null)=>db.query(`INSERT INTO orientation.training_observations
   (assignment_id,step,performer,observer,observed_at,level,corrects,seen,to_repeat,next_owner,due_shift)
   VALUES ($1,$2,$3,$4,date_trunc('milliseconds',now()),$5,$6,$7,$8,$9,$10) RETURNING id`,
   [a.id,step,a.person_id,s.person_id,level,corrects,seen,toRepeat,nextOwner,dueShift]);
  const original=(await insert(3)).rows[0].id;
  const snapshot=async()=>(await db.query('SELECT xmin::text,ctid::text,to_jsonb(o) AS row FROM orientation.training_observations o')).rows;
  const before=await snapshot();
  const course=(await db.query('SELECT * FROM orientation.release')).rows;
  await migrate(db);
  assert.deepEqual(await snapshot(),before);
  assert.deepEqual((await db.query('SELECT * FROM orientation.release')).rows,course);
  assert.equal(course[0].version,'2026-11-16.1');
  await assert.rejects(insert(null),{code:'23514'});
  for(const args of [[null,original,'note'],[null,original,null,'repeat'],[null,original,null,null,s.person_id],
   [null,original,null,null,null,randomUUID()],[0,original],[4,original]])
   await assert.rejects(insert(...args),{code:'23514'});
  const retraction=(await insert(null,original)).rows[0].id;
  await assert.rejects(insert(null,original),{code:'23505'});
  await assert.rejects(insert(null,retraction),{code:'23514'});
  await assert.rejects(insert(2,retraction),{code:'23514'});
  assert.equal(await count(db,'training_effective_observations'),0);
  assert.equal(await count(db,'training_observations'),2);
 });
}
