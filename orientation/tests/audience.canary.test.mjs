import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {count,read,steps,stations,trainingDatabase,write} from './support/training.mjs';
import {deliverNotifications} from '../server/notifications.js';
import {sinkEntries} from '../server/staging.js';

async function checkAudit(db,tokens,commandId,canary){
  const query={action:'audit'};
  for(const who of ['maya','admin'])assert.equal((await read(db,tokens[who],'admin',query)).status,403);
  const audit=await read(db,tokens.owner,'admin',query);
  assert.equal(audit.status,200);
  assert.ok(audit.body.rows.some(row=>row.id===commandId));
  assert.ok(!JSON.stringify(audit.body).includes(canary));
}

test('C03: handoff canary never enters learner responses, unread counts, previews or logs',async t=>{
  const {db,tokens,people,assignments}=await trainingDatabase(t);
  const assignmentId=assignments.shakes,canary='Synthetic staff canary '+randomUUID();
  const logs=[];
  for(const method of ['log','warn','error','info','debug'])t.mock.method(console,method,(...args)=>logs.push(args));
  const responses=async()=>[
    await read(db,tokens.maya,'state'),await read(db,tokens.maya,'course'),
    await read(db,tokens.maya,'today'),await read(db,tokens.maya,'board'),
    ...await Promise.all(Object.values(assignments).map(id=>read(db,tokens.maya,'assignment',{id}))),
    await read(db,tokens.maya,'inbox'),await read(db,tokens.maya,'thread',{assignmentId}),
  ];
  assert.equal((await write(db,tokens.maya,'threadSend',{assignmentId,body:'Synthetic public question'})).status,200);
  const before=await responses();
  const request={assignmentId,action:'post',kind:'follow_up',note:canary,nextOwner:people.jo,step:steps.shakes[0],commandId:randomUUID()};
  const posted=await write(db,tokens.alex,'handoff',request);
  assert.equal(posted.status,200,posted.body.error);
  assert.deepEqual(await write(db,tokens.alex,'handoff',request),posted);
  const handoff=posted.body.handoff;
  assert.equal(handoff.author,people.alex);
  assert.equal(handoff.nextOwner,people.jo);
  assert.ok(handoff.postedAt);
  assert.equal(handoff.acknowledgedAt,null);
  assert.equal((await read(db,tokens.jo,'handoffs',{assignmentId})).body.handoffs[0].note,canary);
  assert.equal((await read(db,tokens.sam,'handoffs',{assignmentId})).status,404);
  const ack={assignmentId,action:'acknowledge',handoffId:handoff.id,expectedRev:0,commandId:randomUUID()};
  assert.equal((await write(db,tokens.alex,'handoff',ack)).status,403);
  const acknowledged=await write(db,tokens.jo,'handoff',ack);
  assert.equal(acknowledged.status,200,acknowledged.body.error);
  assert.equal(acknowledged.body.handoff.rev,1);
  assert.equal(acknowledged.body.handoff.acknowledgedBy,people.jo);
  assert.ok(acknowledged.body.handoff.acknowledgedAt>=handoff.postedAt);
  assert.deepEqual(await write(db,tokens.jo,'handoff',ack),acknowledged);
  assert.equal((await write(db,tokens.jo,'handoff',{...ack,commandId:randomUUID()})).status,409);
  const events=(await db.query('SELECT kind,actor,rev,at FROM orientation.handoff_events ORDER BY id')).rows;
  assert.deepEqual(events.map(e=>[e.kind,e.actor,e.rev]),[['post',people.alex,0],['acknowledge',people.jo,1]]);
  assert.ok(events.every(e=>e.at));
  assert.equal(await count(db,'handoffs'),1);
  for(const query of [{assignmentId},{assignmentId:randomUUID()},{assignmentId:'invalid'},{}]){
    const result=await read(db,tokens.maya,'handoffs',query);
    assert.deepEqual([result.status,result.body],[403,{error:'You do not have access to this.'}]);
  }
  for(const body of [request,ack,{action:'unknown'},{}]){
    const result=await write(db,tokens.maya,'handoff',body);
    assert.deepEqual([result.status,result.body],[403,{error:'You do not have access to this.'}]);
  }
  const after=await responses();
  assert.deepEqual(after,before);
  await checkAudit(db,tokens,request.commandId,canary);
  await deliverNotifications(db);
  const {entries}=await sinkEntries(db);
  assert.ok(entries.some(e=>e.template==='handoff'&&e.recipientId===people.jo));
  assert.ok(!entries.some(e=>e.template==='handoff'&&e.recipientId===people.maya));
  assert.ok(!JSON.stringify(entries).includes(canary));
  assert.ok(!JSON.stringify(after).includes(canary));
  assert.ok(!JSON.stringify(after).includes(handoff.id));
  assert.ok(!JSON.stringify(logs).includes(canary));
  const changes=(await db.query('SELECT * FROM orientation.changes')).rows;
  assert.ok(!JSON.stringify(changes).includes(canary));
  // A learner can never be selected as the next owner.
  assert.equal((await write(db,tokens.alex,'handoff',{...request,nextOwner:people.maya,commandId:randomUUID()})).status,400);
});


test('C03: staff channel canary never enters learner responses, counts, previews, sink or logs',async t=>{
  const {db,tokens,people,assignments}=await trainingDatabase(t);
  const canary='Synthetic channel canary '+randomUUID(),logs=[];
  for(const method of ['log','warn','error','info','debug'])t.mock.method(console,method,(...args)=>logs.push(args));
  const responses=async()=>[
    ...await Promise.all(['state','course','today','board','inbox','channels'].map(op=>read(db,tokens.maya,op))),
    ...await Promise.all(Object.values(assignments).flatMap(id=>[
      read(db,tokens.maya,'assignment',{id}),read(db,tokens.maya,'thread',{assignmentId:id}),read(db,tokens.maya,'handoffs',{assignmentId:id})])),
  ];
  const before=await responses();
  assert.equal((await write(db,tokens.riley,'shift',{businessDate:'2026-12-17',label:'synthetic',start:'09:00',end:'17:00'})).status,200);
  const channels=(await read(db,tokens.alex,'channels')).body.channels;
  for(const channel of [channels.find(c=>c.station===stations.shakes),channels.find(c=>c.kind==='shift')]){
    const commandId=randomUUID();
    assert.equal((await write(db,tokens.alex,'channelSend',{commandId,channelId:channel.id,body:canary,expectedRev:0})).status,200);
    await checkAudit(db,tokens,commandId,canary);
    assert.equal((await read(db,tokens.jo,'channel',{channelId:channel.id})).body.messages[0].body,canary);
    for(const input of [{channelId:channel.id},{channelId:randomUUID()},{channelId:'invalid'},{}]){
      for(const op of ['channels','channel','channelSend','channelRead']){
        const result=op==='channels'||op==='channel'?await read(db,tokens.maya,op,input):await write(db,tokens.maya,op,input);
        assert.deepEqual([result.status,result.body],[403,{error:'You do not have access to this.'}]);
      }
    }
  }
  const after=await responses();
  assert.deepEqual(after,before);
  await deliverNotifications(db);
  const sink=(await sinkEntries(db)).entries;
  assert.ok(sink.length>0);
  assert.ok(!sink.some(e=>e.recipientId===people.maya));
  const jobs=(await db.query('SELECT * FROM orientation.notification_jobs')).rows;
  assert.ok(!JSON.stringify([after,sink,jobs,logs]).includes(canary));
});
