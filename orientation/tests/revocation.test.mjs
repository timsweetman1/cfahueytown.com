import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {read,write,steps,stations,trainingDatabase} from './support/training.mjs';

test('B08: signed-in trainer withdrawal and substitute apply on the next request; attribution survives',async t=>{
  const {db,tokens,people,assignments}=await trainingDatabase(t,{engine:'postgres'});
  const assignmentId=assignments.shakes;
  // Both sessions already exist before the substitute receives a covering grant.
  assert.equal((await write(db,tokens.owner,'grants',{action:'grant',email:'sam@example.invalid',role:'trainer',
    scope:{kind:'area',key:'front-of-house'},reason:'Synthetic substitute'})).status,200);
  const original=(await read(db,tokens.alex,'assignment',{id:assignmentId})).body.assignment;
  const move={assignmentId,stage:original.stage,expectedRev:original.rev,commandId:randomUUID()};
  assert.equal((await write(db,tokens.alex,'move',move)).status,200);
  const observation={assignmentId,step:steps.shakes[0],level:1,seen:'Synthetic evidence',commandId:randomUUID()};
  assert.equal((await write(db,tokens.alex,'observe',observation)).status,200);
  const message={assignmentId,body:'Synthetic history',commandId:randomUUID()};
  assert.equal((await write(db,tokens.alex,'threadSend',message)).status,200);
  const marker={assignmentId,lastSeq:1,expectedRev:0,commandId:randomUUID()};
  assert.equal((await write(db,tokens.alex,'threadRead',marker)).status,200);
  const handoff={assignmentId,action:'post',kind:'observation',note:'Synthetic handoff',nextOwner:people.alex,commandId:randomUUID()};
  const posted=await write(db,tokens.alex,'handoff',handoff);
  assert.equal(posted.status,200);
  const ack={assignmentId,action:'acknowledge',handoffId:posted.body.handoff.id,expectedRev:0,commandId:randomUUID()};
  assert.equal((await write(db,tokens.alex,'handoff',ack)).status,200);
  const channel=(await read(db,tokens.alex,'channels')).body.channels.find(c=>c.station===stations.shakes);
  const channelMessage={channelId:channel.id,body:'Synthetic channel history',expectedRev:0,commandId:randomUUID()};
  assert.equal((await write(db,tokens.alex,'channelSend',channelMessage)).status,200);
  const channelMarker={channelId:channel.id,lastSeq:1,expectedRev:0,commandId:randomUUID()};
  assert.equal((await write(db,tokens.alex,'channelRead',channelMarker)).status,200);
  assert.equal((await read(db,tokens.sam,'assignment',{id:assignmentId})).status,404);
  const priorSync=await read(db,tokens.alex,'sync');
  assert.equal(priorSync.status,200);
  assert.equal((await write(db,tokens.riley,'assign',{action:'unstaff',assignmentId,personId:people.alex,reason:'Synthetic withdrawal'})).status,200);
  assert.equal((await write(db,tokens.riley,'assign',{action:'staff',assignmentId,personId:people.sam})).status,200);
  for(const query of [{},{cursor:priorSync.body.cursor}]){
    const withdrawn=await read(db,tokens.alex,'sync',query);
    assert.equal(withdrawn.status,200);
    assert.ok(withdrawn.body.changes.every(c=>c.assignmentId!==assignmentId));
  }
  // xmin is cluster-wide, so parallel test databases can delay this window.
  let replacement,cursor;
  for(let i=0;i<800;i++){
    replacement=await read(db,tokens.sam,'sync',cursor?{cursor}:{});
    assert.equal(replacement.status,200);
    if(replacement.body.changes.some(c=>c.assignmentId===assignmentId&&c.audience==='handoff'))break;
    cursor=replacement.body.cursor;
    await new Promise(resolve=>setTimeout(resolve,25));
  }
  assert.ok(replacement.body.changes.some(c=>c.assignmentId===assignmentId&&c.audience==='handoff'));
  for(const op of ['thread','handoffs'])assert.equal((await read(db,tokens.alex,op,{assignmentId})).status,404);
  for(const [op,input] of [['threadSend',message],['threadRead',marker],['handoff',handoff],['handoff',ack],['observe',observation],['move',move]]){
    assert.equal((await write(db,tokens.alex,op,input)).status,404,op+' replay');
    assert.equal((await write(db,tokens.alex,op,{...input,commandId:randomUUID()})).status,404,op+' fresh');
  }
  assert.equal((await read(db,tokens.alex,'assignment',{id:assignmentId})).status,404);
  assert.ok(!(await read(db,tokens.alex,'today')).body.training.some(a=>a.id===assignmentId));
  assert.ok(!(await read(db,tokens.alex,'board')).body.cards.some(a=>a.id===assignmentId));
  assert.deepEqual((await read(db,tokens.alex,'inbox')).body,{threads:[],unread:0});
  const substitute=(await read(db,tokens.sam,'assignment',{id:assignmentId})).body.assignment;
  assert.equal(substitute.observations[0].observer.id,people.alex);
  assert.ok((await read(db,tokens.sam,'today')).body.training.some(a=>a.id===assignmentId));
  assert.ok((await read(db,tokens.sam,'board')).body.cards.some(a=>a.id===assignmentId));
  assert.equal((await read(db,tokens.sam,'thread',{assignmentId})).body.messages[0].author,people.alex);
  assert.equal((await read(db,tokens.sam,'handoffs',{assignmentId})).body.handoffs[0].author,people.alex);
  assert.equal((await read(db,tokens.sam,'inbox')).body.threads.length,1);
  assert.equal((await write(db,tokens.sam,'threadSend',{assignmentId,body:'Synthetic substitute reply'})).status,200);
  assert.equal((await write(db,tokens.sam,'threadRead',{assignmentId,lastSeq:2,expectedRev:0})).status,200);
  assert.equal((await write(db,tokens.sam,'handoff',{...handoff,nextOwner:people.sam,commandId:randomUUID()})).status,200);
  // Assignment withdrawal preserves independent channel grants; revoking the
  // covering grant removes channel access immediately, including old replays.
  assert.equal((await read(db,tokens.alex,'channel',{channelId:channel.id})).status,200);
  const grant=(await db.query("SELECT id FROM orientation.active_grants WHERE person_id=$1 AND role='trainer'",[people.alex])).rows[0];
  assert.equal((await write(db,tokens.owner,'grants',{action:'revoke',grantId:grant.id,reason:'Synthetic role withdrawal'})).status,200);
  const revoked=await read(db,tokens.alex,'sync');
  assert.equal(revoked.status,200);
  assert.deepEqual(revoked.body.changes,[]);
  for(const op of ['channels','channel'])assert.deepEqual((await read(db,tokens.alex,op,{channelId:channel.id})).body,{error:'You do not have access to this.'});
  for(const [op,input] of [['channelSend',channelMessage],['channelRead',channelMarker]]){
    const result=await write(db,tokens.alex,op,input);
    assert.deepEqual([result.status,result.body],[403,{error:'You do not have access to this.'}]);
  }
  assert.equal((await read(db,tokens.sam,'channel',{channelId:channel.id})).body.messages[0].author,people.alex);
  assert.equal((await write(db,tokens.sam,'channelSend',{channelId:channel.id,expectedRev:1,body:'Synthetic substitute channel reply'})).status,200);
  assert.equal((await write(db,tokens.sam,'channelRead',{channelId:channel.id,lastSeq:2,expectedRev:0})).status,200);
});
