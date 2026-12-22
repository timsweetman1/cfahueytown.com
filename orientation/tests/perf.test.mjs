import test from 'node:test';
import assert from 'node:assert/strict';
import {disposable} from './support/fixtures.mjs';
import {migrate,migrations} from '../server/migrate.js';
import {postgresSkip} from './support/postgres.mjs';
import {stagingPeople} from '../../staging/synthetic.mjs';
import {seedTraining} from '../../staging/training-seed.mjs';
import {read,write,stations,trainingDatabase} from './support/training.mjs';

for(const engine of ['pglite','postgres']){
 const skip=engine==='postgres'?postgresSkip:false;
 test(`${engine}: 032 preserves populated pre-migration assignment and channel audiences`,{skip},async t=>{
  const db=await disposable(t,engine);
  await migrate(db,{list:migrations.filter(m=>m.id<'032')});
  for(const p of stagingPeople)await db.query('INSERT INTO orientation.accounts(email,manager) VALUES ($1,$2)',[p.email,!!p.manager]);
  const owner=stagingPeople.find(p=>p.role==='owner');
  for(const p of stagingPeople.filter(p=>p.grant)){
   await db.query(`INSERT INTO orientation.grants(person_id,role,scope_kind,scope_key,granted_by,reason)
    SELECT l.person_id,$1,$2,$3,o.person_id,'Synthetic grant' FROM orientation.logins l,orientation.logins o
    WHERE l.email=$4 AND o.email=$5`,[p.grant.role,p.grant.scope.kind,p.grant.scope.key,p.email,owner.email]);
  }
  await seedTraining(db);
  const audiences=async()=> (await db.query(`SELECT l.person_id,a.id,
    orientation.assignment_view(l.person_id,a.id) AS audience,
    orientation.channel_member(l.person_id,a.station) AS station,
    orientation.channel_member(l.person_id,NULL) AS shift
    FROM orientation.logins l CROSS JOIN orientation.training_assignments a ORDER BY l.person_id,a.id`)).rows;
  const before=await audiences();
  assert.deepEqual(new Set(before.map(r=>r.audience)),new Set(['self','lead','staff',null]));
  await migrate(db);
  assert.deepEqual(await audiences(),before);
  const batch=await db.query(`SELECT l.person_id,v.assignment_id AS id,v.audience FROM orientation.logins l
    CROSS JOIN LATERAL orientation.assignment_views(l.person_id) v ORDER BY l.person_id,v.assignment_id`);
  assert.deepEqual(batch.rows,before.map(({station,shift,...row})=>row));
 });

 test(`${engine}: scoped search pages exclude private handoffs, learners and removed trainers`,{skip},async t=>{
  const {db,people,assignments,tokens}=await trainingDatabase(t,{engine});
  const assignmentId=assignments.shakes;
  const channel=(await read(db,tokens.alex,'channels')).body.channels.find(c=>c.station===stations.shakes);
  await write(db,tokens.alex,'channelSend',{channelId:channel.id,body:'Synthetic channel',expectedRev:0});
  await write(db,tokens.alex,'handoff',{action:'post',assignmentId,kind:'follow_up',note:'Synthetic private note',nextOwner:people.jo});
  await write(db,tokens.maya,'threadSend',{assignmentId,body:'Synthetic question'});
  const inbox=(await read(db,tokens.alex,'inbox')).body;
  const detail=(await read(db,tokens.alex,'thread',{assignmentId})).body;
  assert.equal(inbox.threads[0].sentAt,detail.messages[0].sentAt);
  for(const role of ['maya','admin'])assert.equal((await read(db,tokens[role],'messageIndex')).status,403);
  assert.deepEqual((await read(db,tokens.sam,'messageIndex')).body.messages,[]);
  const index=async(offset=0)=>(await read(db,tokens.alex,'messageIndex',{offset:String(offset)})).body;
  assert.deepEqual((await index()).messages.map(m=>m.body),['Synthetic channel','Synthetic question']);
  assert.equal((await read(db,tokens.alex,'messageIndex',{offset:'-1'})).status,400);
  const threadId=inbox.threads[0].id;
  for(let i=2;i<=129;i++){
   await db.query('UPDATE orientation.threads SET last_seq=last_seq+1 WHERE id=$1',[threadId]);
   await db.query('INSERT INTO orientation.thread_messages(thread_id,seq,author,body) VALUES($1,$2,$3,$4)',
     [threadId,i,people.maya,'Synthetic question '+i]);
  }
  const first=await index(),second=await index(first.next);
  assert.equal(first.messages.length,128);
  assert.equal(new Set([...first.messages,...second.messages].map(m=>m.id)).size,130);
  assert.equal(second.next,null);
  assert.equal((await read(db,tokens.alex,'inbox')).body.unread,129);
  await write(db,tokens.riley,'assign',{action:'unstaff',assignmentId,personId:people.alex,reason:'Synthetic change'});
  assert.deepEqual((await index()).messages.map(m=>m.body),['Synthetic channel']);
  assert.deepEqual((await index(first.next)).messages,[]);
 });
}
