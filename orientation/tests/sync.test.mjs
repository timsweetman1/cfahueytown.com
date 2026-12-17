import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {read,write,steps,stations,trainingDatabase} from './support/training.mjs';

async function sync(db,token,cursor){
  const result=await read(db,token,'sync',cursor===undefined?{}:{cursor});
  assert.equal(result.status,200,result.body.error);
  assert.equal(typeof result.body.cursor,'string');
  for(const change of result.body.changes){
    assert.deepEqual(Object.keys(change).sort(),['assignmentId','at','audience','container','id']);
    assert.ok(change.at);
  }
  return result.body;
}
const ids=result=>result.changes.map(c=>c.id);
// Snapshot xmin is cluster-wide: other parallel test databases can temporarily
// hold it back too. Follow consecutive windows until the known commits arrive.
async function through(db,token,cursor,expected){
  const changes=[];
  for(let i=0;i<800;i++){
    const result=await sync(db,token,cursor);
    changes.push(...result.changes);cursor=result.cursor;
    assert.equal(new Set(changes.map(c=>c.id)).size,changes.length);
    if(expected.every(id=>changes.some(c=>c.id===id)))return {changes,cursor};
    await new Promise(resolve=>setTimeout(resolve,25));
  }
  assert.fail('Committed changes did not reach the sync window.');
}
const loggedIds=async db=>(await db.query('SELECT id FROM orientation.changes ORDER BY id')).rows.map(r=>r.id);
const shared=(db,assignmentId,personId,body='Synthetic shared next step')=>db.query(`
  INSERT INTO orientation.shared_steps(assignment_id,body,set_by) VALUES ($1,$2,$3)`,[assignmentId,body,personId]);

test('B05: sync windows return each change once, including reversed commit order and empty windows',async t=>{
  const {db,tokens,people,assignments}=await trainingDatabase(t,{engine:'postgres'});
  const first=await through(db,tokens.alex,undefined,await loggedIds(db));
  assert.ok(first.changes.length>0);
  const empty=await sync(db,tokens.alex,first.cursor);
  assert.deepEqual(empty.changes,[]);
  assert.deepEqual((await sync(db,tokens.alex,empty.cursor)).changes,[]);
  const holder=await db.connect();
  let during,earlyId,lateId;
  try{
    await holder.query('BEGIN');
    await shared(holder,assignments.shakes,people.alex,'Synthetic earlier writer');
    earlyId=(await holder.query('SELECT id FROM orientation.changes WHERE txid=pg_current_xact_id()')).rows[0].id;
    await shared(db,assignments.shakes,people.jo,'Synthetic later writer commits first');
    lateId=(await db.query('SELECT id FROM orientation.changes ORDER BY id DESC LIMIT 1')).rows[0].id;
    assert.ok(BigInt(lateId)>BigInt(earlyId));
    during=await sync(db,tokens.alex,empty.cursor);
    assert.deepEqual(during.changes,[],'xmin holds back even the later committed change');
    assert.deepEqual((await sync(db,tokens.alex,during.cursor)).changes,[]);
    await holder.query('COMMIT');
  }finally{await holder.query('ROLLBACK');holder.release()}
  const after=await through(db,tokens.alex,during.cursor,[earlyId,lateId]);
  assert.deepEqual(ids(after),[earlyId,lateId]);
  assert.deepEqual((await sync(db,tokens.alex,during.cursor)).changes,after.changes,'retrying a window returns the same changes');
  const end=await sync(db,tokens.alex,after.cursor);
  assert.deepEqual(end.changes,[]);
  await shared(db,assignments.shakes,people.alex);
  const next=await through(db,tokens.alex,end.cursor,[(await loggedIds(db)).at(-1)]);
  assert.equal(next.changes.length,1);
  const all=[...ids(first),...ids(after),...ids(next)];
  assert.equal(new Set(all).size,all.length);
  assert.deepEqual([...all].sort(),(await db.query('SELECT id FROM orientation.changes ORDER BY id')).rows.map(r=>r.id).sort());
  assert.deepEqual((await sync(db,tokens.alex,next.cursor)).changes,[]);
});

test('B05: sync rejects malformed, tampered and another person\'s cursors with a plain 400',async t=>{
  const {db,tokens}=await trainingDatabase(t,{engine:'postgres'});
  const {cursor}=await sync(db,tokens.alex);
  const decoded=Buffer.from(cursor,'base64url').toString('utf8');
  const altered=Buffer.from(decoded.replace(/^1:\d+:/,'1:0:')).toString('base64url');
  for(const value of ['',null,[],{},'not-a-cursor','x'.repeat(101),cursor+'=',altered]){
    const result=await read(db,tokens.alex,'sync',{cursor:value});
    assert.deepEqual([result.status,result.body],[400,{error:'Invalid sync cursor.'}]);
  }
  const other=await read(db,tokens.maya,'sync',{cursor});
  assert.deepEqual([other.status,other.body],[400,{error:'Invalid sync cursor.'}]);
});

test('B05: current audiences hide canary notes and other read markers; handoff attribution and shared step stay separate',async t=>{
  const {db,tokens,people,assignments}=await trainingDatabase(t,{engine:'postgres'});
  const assignmentId=assignments.shakes,canary='Synthetic sync staff canary '+randomUUID();
  const before=await sync(db,tokens.maya);
  const posted=await write(db,tokens.alex,'handoff',{assignmentId,action:'post',kind:'follow_up',
    note:canary,nextOwner:people.jo,step:steps.shakes[0]});
  assert.equal(posted.status,200);
  const handoff=posted.body.handoff;
  assert.equal(handoff.author,people.alex);
  assert.equal(handoff.nextOwner,people.jo);
  assert.ok(handoff.postedAt);
  const ack=await write(db,tokens.jo,'handoff',{assignmentId,action:'acknowledge',handoffId:handoff.id,expectedRev:0});
  assert.equal(ack.status,200);
  assert.equal(ack.body.handoff.acknowledgedBy,people.jo);
  assert.ok(ack.body.handoff.acknowledgedAt>=handoff.postedAt);
  const events=(await db.query('SELECT actor,kind,at FROM orientation.handoff_events WHERE handoff_id=$1 ORDER BY rev',[handoff.id])).rows;
  assert.deepEqual(events.map(e=>[e.actor,e.kind]),[[people.alex,'post'],[people.jo,'acknowledge']]);
  assert.ok(events.every(e=>e.at));
  await shared(db,assignmentId,people.alex);
  const sharedOnly=await through(db,tokens.maya,before.cursor,[(await loggedIds(db)).at(-1)]);
  assert.deepEqual(sharedOnly.changes.map(c=>c.audience),['shared']);
  assert.equal((await read(db,tokens.maya,'handoffs',{assignmentId})).status,403);
  assert.equal((await write(db,tokens.alex,'observe',{assignmentId,step:steps.shakes[0],level:1,seen:'Synthetic evidence'})).status,200);
  assert.equal((await write(db,tokens.maya,'threadSend',{assignmentId,body:'Synthetic question'})).status,200);
  for(const label of ['maya','alex','jo'])assert.equal((await write(db,tokens[label],'threadRead',{assignmentId,lastSeq:1,expectedRev:0})).status,200);
  const channel=(await read(db,tokens.alex,'channels')).body.channels.find(c=>c.station===stations.shakes);
  assert.equal((await write(db,tokens.alex,'channelSend',{channelId:channel.id,body:canary,expectedRev:0})).status,200);
  for(const label of ['alex','jo'])assert.equal((await write(db,tokens[label],'channelRead',{channelId:channel.id,lastSeq:1,expectedRev:0})).status,200);
  const other=await write(db,tokens.riley,'assign',{action:'create',personId:people.sam,station:stations.shakes});
  assert.equal(other.status,200);
  assert.equal((await write(db,tokens.sam,'threadSend',{assignmentId:other.body.assignment.id,body:'Synthetic unrelated question'})).status,200);
  const foreignChannel=(await read(db,tokens.owner,'channels')).body.channels.find(c=>c.station===stations.fries);
  assert.equal((await write(db,tokens.owner,'channelSend',{channelId:foreignChannel.id,body:canary,expectedRev:0})).status,200);
  // Wait until the last commit has passed the cluster-wide xmin boundary.
  await through(db,tokens.owner,undefined,[(await loggedIds(db)).at(-1)]);
  const learner=await sync(db,tokens.maya);
  assert.deepEqual([...new Set(learner.changes.map(c=>c.audience))].sort(),['progress','read','shared','thread']);
  assert.ok(learner.changes.every(c=>Object.values(assignments).includes(c.assignmentId)));
  const ownReads=async personId=>(await db.query("SELECT id FROM orientation.changes WHERE audience='read' AND person_id=$1",[personId])).rows.map(r=>r.id).sort();
  assert.deepEqual(learner.changes.filter(c=>c.audience==='read').map(c=>c.id).sort(),await ownReads(people.maya));
  const trainer=await sync(db,tokens.alex);
  assert.ok(trainer.changes.some(c=>c.audience==='board'));
  assert.equal(trainer.changes.filter(c=>c.audience==='handoff'&&c.container===handoff.id).length,2);
  assert.ok(trainer.changes.some(c=>c.audience==='channel'&&c.container===channel.id));
  assert.ok(trainer.changes.every(c=>c.assignmentId!==other.body.assignment.id&&c.container!==foreignChannel.id));
  assert.deepEqual(trainer.changes.filter(c=>c.audience==='read').map(c=>c.id).sort(),await ownReads(people.alex));
  assert.ok(!JSON.stringify([learner,trainer,sharedOnly]).includes(canary));
  assert.ok(!JSON.stringify(learner).includes(handoff.id));
});
