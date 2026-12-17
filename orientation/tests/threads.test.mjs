import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {signIn} from './support/fixtures.mjs';
import {count,read,released,stations,trainingDatabase,write} from './support/training.mjs';

const send=(db,token,assignmentId,body,commandId=randomUUID())=>write(db,token,'threadSend',{assignmentId,body,commandId});
const mark=(db,token,assignmentId,lastSeq,expectedRev)=>write(db,token,'threadRead',{assignmentId,lastSeq,expectedRev});

test('C02: question, reply and third authorized session keep per-person unread markers and retry once',async t=>{
  const {db,tokens,people,assignments}=await trainingDatabase(t);
  const assignmentId=assignments.shakes,commandId=randomUUID();
  const question=await send(db,tokens.maya,assignmentId,'Synthetic question?',commandId);
  assert.equal(question.status,200,question.body.error);
  assert.deepEqual(await send(db,tokens.maya,assignmentId,'Synthetic question?',commandId),question);
  assert.equal((await send(db,tokens.maya,assignmentId,'Changed question',commandId)).status,409);
  const replyId=randomUUID();
  const reply=await send(db,tokens.alex,assignmentId,'Synthetic reply.',replyId);
  assert.equal(reply.status,200,reply.body.error);
  const third=await read(db,tokens.jo,'thread',{assignmentId});
  assert.equal(third.status,200);
  assert.deepEqual(third.body.messages.map(m=>[m.seq,m.author]),[[1,people.maya],[2,people.alex]]);
  assert.equal(third.body.unread,2);
  const marker={assignmentId,lastSeq:2,expectedRev:0,commandId:randomUUID()};
  const marked=await write(db,tokens.jo,'threadRead',marker);
  assert.equal(marked.status,200);
  assert.deepEqual(await write(db,tokens.jo,'threadRead',marker),marked);
  const joOtherSession=await signIn(db,'jo@example.invalid');
  for(const [token,unread] of [[joOtherSession,0],[tokens.alex,2],[tokens.maya,2]]){
    const inbox=await read(db,token,'inbox');
    assert.equal(inbox.body.unread,unread);
    assert.equal(inbox.body.threads[0].preview,'Synthetic reply.');
    assert.equal((await read(db,token,'thread',{assignmentId})).body.unread,unread);
  }
  assert.equal((await mark(db,tokens.jo,assignmentId,2,0)).status,409);
  assert.equal((await mark(db,tokens.maya,assignmentId,3,0)).status,400);
  assert.equal(await count(db,'thread_messages'),2);
  for(const label of ['sam','admin']){
    // Unrelated staff and an administrator cannot read, send or mark this thread.
    assert.ok(tokens[label]);
    assert.deepEqual((await read(db,tokens[label],'thread',{assignmentId})).body,{error:'Assignment not found.'});
    assert.equal((await send(db,tokens[label],assignmentId,'Synthetic intrusion')).status,404);
    assert.equal((await mark(db,tokens[label],assignmentId,2,0)).status,404);
    assert.deepEqual((await read(db,tokens[label],'inbox')).body,{threads:[],unread:0});
  }
  const other=await write(db,tokens.riley,'assign',{action:'create',personId:people.sam,station:stations.shakes});
  assert.equal(other.status,200);
  const otherId=other.body.assignment.id;
  assert.equal((await send(db,tokens.sam,otherId,'Synthetic other learner question')).status,200);
  assert.equal((await read(db,tokens.maya,'thread',{assignmentId:otherId})).status,404);
  assert.equal((await read(db,tokens.maya,'inbox')).body.threads.length,1);
  assert.equal((await read(db,tokens.sam,'inbox')).body.threads[0].lastSeq,1);
  const removed=await write(db,tokens.riley,'assign',{action:'unstaff',assignmentId,personId:people.alex,reason:'Synthetic staffing change'});
  assert.equal(removed.status,200);
  assert.equal((await read(db,tokens.alex,'thread',{assignmentId})).status,404);
  assert.equal((await send(db,tokens.alex,assignmentId,'Synthetic reply.',replyId)).status,404);
  assert.deepEqual((await read(db,tokens.alex,'inbox')).body,{threads:[],unread:0});
});

test('C02: concurrent sends and retries allocate one sequence per message on Postgres 16',async t=>{
  const {db,tokens,assignments}=await trainingDatabase(t,{engine:'postgres'});
  const id=assignments.shakes,commandId=randomUUID();
  const results=await released(db,id,3,[
    ()=>send(db,tokens.maya,id,'Synthetic concurrent question',commandId),
    ()=>send(db,tokens.maya,id,'Synthetic concurrent question',commandId),
    ()=>send(db,tokens.jo,id,'Synthetic concurrent reply'),
  ]);
  assert.deepEqual(results.map(r=>r.status),[200,200,200]);
  assert.deepEqual(results[0].body,results[1].body);
  assert.equal(await count(db,'thread_messages'),2);
  assert.deepEqual((await read(db,tokens.alex,'thread',{assignmentId:id})).body.messages.map(m=>m.seq),[1,2]);
  const reads=await released(db,id,2,[()=>mark(db,tokens.alex,id,1,0),()=>mark(db,tokens.alex,id,2,0)]);
  assert.deepEqual(reads.map(r=>r.status).sort(),[200,409]);
});
