import {test} from 'node:test';
import assert from 'node:assert/strict';
import {command,requestHash,updateAtRev} from '../server/commands.js';
import {transaction} from '../server/transaction.js';
import {commandId,disposable} from './support/fixtures.mjs';
import {migrate} from '../server/migrate.js';
import {initialize} from '../server/store.js';

// A stand-in for the rev-carrying rows later deliverables add (assignments, handoffs).
async function withCards(t){
  const db=await disposable(t);
  await initialize(db);
  await migrate(db);
  await db.query('CREATE TABLE orientation.test_cards(id int PRIMARY KEY, stage text NOT NULL, rev int NOT NULL DEFAULT 0)');
  await db.query("INSERT INTO orientation.test_cards(id,stage) VALUES (1,'new')");
  const person=(await db.query('SELECT person_id FROM orientation.people LIMIT 1')).rows[0]?.person_id
    ??(await db.query('INSERT INTO orientation.people DEFAULT VALUES RETURNING person_id')).rows[0].person_id;
  const move=(stage)=>rev=>db.query('UPDATE orientation.test_cards SET stage=$1,rev=rev+1 WHERE id=1 AND rev=$2 RETURNING stage,rev',[stage,rev]);
  const current=async()=>(await db.query('SELECT stage,rev FROM orientation.test_cards WHERE id=1')).rows[0];
  return {db,person,move,current};
}

test('a write at the expected rev applies once, and a stale one gets 409 with what is there now',async t=>{
  const {db,move,current}=await withCards(t);
  assert.deepEqual(await updateAtRev(0,move('practicing'),current),{stage:'practicing',rev:1});
  // A second screen still showing rev 0 is refused, told what changed, and writes nothing.
  await assert.rejects(updateAtRev(0,move('finished'),current),error=>{
    assert.equal(error.status,409);
    assert.deepEqual(error.detail,{current:{stage:'practicing',rev:1}});
    assert.match(error.message,/draft is kept/);
    return true;
  });
  assert.deepEqual(await current(),{stage:'practicing',rev:1});
  // A row that is gone is a 404, not a stale write.
  await db.query('DELETE FROM orientation.test_cards');
  await assert.rejects(updateAtRev(1,move('finished'),current),{status:404});
  for(const bad of [undefined,-1,1.5,'1'])await assert.rejects(updateAtRev(bad,move('x'),current),{status:400});
});

test('a command that fails stores nothing, so its retry runs again',async t=>{
  const {db,person}=await withCards(t);
  const id=commandId();
  let runs=0;
  const attempt=fail=>transaction(db,client=>command(client,{personId:person,commandId:id,op:'test',request:{a:1}},async()=>{
    runs++;
    await client.query('UPDATE orientation.test_cards SET rev=rev+1 WHERE id=1');
    if(fail)throw Object.assign(new Error('Synthetic failure.'),{status:503});
    return {done:true};
  }));
  await assert.rejects(attempt(true),{status:503});
  assert.equal((await db.query('SELECT count(*)::int AS n FROM orientation.commands')).rows[0].n,0);
  assert.equal((await db.query('SELECT rev FROM orientation.test_cards')).rows[0].rev,0);
  assert.deepEqual(await attempt(false),{done:true});
  assert.deepEqual(await attempt(false),{done:true});
  assert.equal(runs,2);
  assert.equal((await db.query('SELECT rev FROM orientation.test_cards')).rows[0].rev,1);
  // Key order is not part of what a request means; a malformed id is refused.
  assert.equal(requestHash('test',{a:1,b:[{c:2,d:3}]}),requestHash('test',{b:[{d:3,c:2}],a:1}));
  assert.notEqual(requestHash('test',{a:1}),requestHash('other',{a:1}));
  await assert.rejects(transaction(db,client=>command(client,{personId:person,commandId:'not-an-id',op:'test',request:{}},async()=>({}))),{status:400});
});
