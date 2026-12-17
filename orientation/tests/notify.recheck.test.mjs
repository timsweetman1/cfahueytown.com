import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {read,stations,trainingDatabase,write,count} from './support/training.mjs';
import {deliverNotifications} from '../server/notifications.js';
import {sinkEntries} from '../server/staging.js';

test('C04: queued delivery rechecks assignment and grant membership; stale channel posts conflict',async t=>{
  const {db,tokens,people,assignments}=await trainingDatabase(t,{engine:'postgres'});
  const assignmentId=assignments.shakes;
  const channel=(await read(db,tokens.alex,'channels')).body.channels.find(c=>c.station===stations.shakes);
  const request={channelId:channel.id,body:'Synthetic channel message',expectedRev:0,commandId:randomUUID()};
  const posted=await write(db,tokens.alex,'channelSend',request);
  assert.equal(posted.status,200,posted.body.error);
  assert.deepEqual(await write(db,tokens.alex,'channelSend',request),posted);
  assert.equal((await write(db,tokens.jo,'channelSend',{...request,commandId:randomUUID()})).status,409);
  assert.equal(await count(db,'channel_messages'),1);
  assert.equal((await write(db,tokens.jo,'threadSend',{assignmentId,body:'Synthetic question'})).status,200);
  assert.equal((await write(db,tokens.jo,'handoff',{assignmentId,action:'post',kind:'follow_up',note:'Synthetic note',nextOwner:people.alex})).status,200);
  assert.equal(await count(db,'notification_jobs','recipient=$1',[people.alex]),2);
  assert.equal((await write(db,tokens.riley,'assign',{action:'unstaff',assignmentId,personId:people.alex,reason:'Synthetic withdrawal'})).status,200);
  const grant=(await db.query("SELECT id FROM orientation.active_grants WHERE person_id=$1 AND role='trainer'",[people.jo])).rows[0];
  assert.equal((await write(db,tokens.owner,'grants',{action:'revoke',grantId:grant.id,reason:'Synthetic withdrawal'})).status,200);
  const result=await deliverNotifications(db);
  assert.ok(result.delivered>0);
  assert.ok(result.dropped>=3);
  const sink=(await sinkEntries(db)).entries;
  assert.ok(!sink.some(e=>[people.alex,people.jo].includes(e.recipientId)));
  assert.ok(sink.some(e=>e.recipientId===people.maya&&e.template==='thread'));
  assert.ok(!sink.some(e=>e.recipientId===people.maya&&e.template!=='thread'));
  assert.ok(!JSON.stringify(sink).includes('Synthetic'));
  assert.deepEqual(await deliverNotifications(db),{delivered:0,dropped:0});
  assert.equal(await count(db,'notification_jobs','settled_at IS NULL'),0);
});

test('C04: station scope, shift membership, independent markers and stale writes',async t=>{
  const {db,tokens,people}=await trainingDatabase(t);
  assert.equal((await write(db,tokens.riley,'shift',{businessDate:'2026-12-17',label:'synthetic',start:'09:00',end:'17:00'})).status,200);
  const channels=(await read(db,tokens.alex,'channels')).body.channels;
  assert.ok(channels.some(c=>c.kind==='shift'));
  assert.ok(!channels.some(c=>c.station===stations.fries));
  for(const channel of [channels.find(c=>c.station===stations.shakes),channels.find(c=>c.kind==='shift')]){
    const channelId=channel.id;
    const sent=await write(db,tokens.alex,'channelSend',{channelId,body:'Synthetic staff message',expectedRev:0});
    assert.equal(sent.status,200,sent.body.error);
    assert.equal(sent.body.message.author,people.alex);
    const marker={channelId,lastSeq:1,expectedRev:0,commandId:randomUUID()};
    const marked=await write(db,tokens.jo,'channelRead',marker);
    assert.equal(marked.status,200);
    assert.deepEqual(await write(db,tokens.jo,'channelRead',marker),marked);
    assert.equal((await read(db,tokens.jo,'channel',{channelId})).body.unread,0);
    assert.equal((await read(db,tokens.alex,'channel',{channelId})).body.unread,1);
    assert.equal((await write(db,tokens.jo,'channelRead',{...marker,commandId:randomUUID()})).status,409);
    assert.equal((await write(db,tokens.alex,'channelRead',{channelId,lastSeq:2,expectedRev:0})).status,400);
    assert.equal((await read(db,tokens.sam,'channel',{channelId})).status,channel.kind==='shift'?200:404);
    if(channel.kind==='station')for(const op of ['channelSend','channelRead'])
      assert.equal((await write(db,tokens.sam,op,{channelId,body:'Synthetic intrusion',lastSeq:1,expectedRev:0})).status,404);
  }
});
