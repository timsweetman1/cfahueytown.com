// B07, B04 (data half), E1, E2, E3 and E6 through the real handler. Riley leads
// front of house, Alex and Jo train there, Sam trains in the kitchen and is not
// on any of Maya's cards. Everything is synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import {ids,restrictedCanary} from '../../staging/synthetic-board.mjs';
import {stationId} from '../server/template-plan.js';
import {postgresSkip} from './support/postgres.mjs';
import {count,observe,read,released,revOf,stations,steps,trainingDatabase,write} from './support/training.mjs';

const approve=(db,token,assignmentId,expectedRev,reason='Synthetic sign-off')=>write(db,token,'approve',{assignmentId,reason,expectedRev});
const reopen=(db,token,assignmentId,expectedRev,reason)=>write(db,token,'reopen',{assignmentId,expectedRev,...(reason===undefined?{}:{reason})});
async function allOnOwn(db,token,id,keys){
  for(const key of keys)assert.equal((await observe(db,token,id,key,3)).status,200);
}

test('sign-off is refused while any step is missing or below level 3, and a corrected 3 does not count (B07)',async t=>{
  const {db,tokens,assignments}=await trainingDatabase(t);
  const id=assignments.shakes,[first,second,third]=steps.shakes;
  const refused=async expected=>{
    const result=await approve(db,tokens.riley,id,await revOf(db,id));
    assert.deepEqual([result.status,result.body.error,result.body.counts],
      [409,'Every step needs a level 3 (on their own) observation before sign-off.',expected]);
  };
  await refused({steps:3,onOwn:0,again:0,awaiting:3});
  await allOnOwn(db,tokens.alex,id,[first,second]);
  assert.equal((await observe(db,tokens.jo,id,third,2,{toRepeat:'Synthetic: one more rep'})).status,200);
  await refused({steps:3,onOwn:2,again:1,awaiting:0});
  // A later 3 clears the rep; correcting that 3 back out makes the step need another rep again.
  const three=await observe(db,tokens.jo,id,third,3);
  const corrected=await observe(db,tokens.jo,id,third,2,{corrects:three.body.observation.id,seen:'Synthetic: recorded on the wrong step'});
  assert.equal(corrected.status,200,corrected.body?.error);
  await refused({steps:3,onOwn:2,again:1,awaiting:0});
  assert.equal(await count(db,'training_approvals'),0);
  // Neither a trainer nor the trainee can sign off.
  await allOnOwn(db,tokens.jo,id,[third]);
  assert.deepEqual((await approve(db,tokens.alex,id,await revOf(db,id))).status,403);
  assert.deepEqual((await approve(db,tokens.maya,id,await revOf(db,id))).status,403);
  const signed=await approve(db,tokens.riley,id,await revOf(db,id));
  assert.equal(signed.status,200,signed.body?.error);
  // The approval records the observation each step relied on, and further observations wait for a reopen.
  const {rows:[row]}=await db.query('SELECT evidence FROM orientation.training_approvals WHERE assignment_id=$1',[id]);
  assert.deepEqual(row.evidence.map(e=>e.step),steps.shakes);
  const late=await observe(db,tokens.alex,id,first,2);
  assert.deepEqual([late.status,late.body.error],[409,'This station is signed off. Reopen it to record more.']);
});

test('a second sign-off is refused, reopen needs a dated reason, and a reopened station can be signed again (B07)',async t=>{
  const {db,tokens,assignments}=await trainingDatabase(t);
  const id=assignments.shakes;
  await allOnOwn(db,tokens.alex,id,steps.shakes);
  assert.equal((await approve(db,tokens.riley,id,await revOf(db,id))).status,200);
  const twice=await approve(db,tokens.owner,id,await revOf(db,id));
  assert.deepEqual([twice.status,twice.body.error],[409,'This station is already signed off.']);
  for(const reason of [undefined,'','   ','x'.repeat(501)]){
    const result=await reopen(db,tokens.riley,id,await revOf(db,id),reason);
    assert.deepEqual([result.status,result.body.error],[400,'Add a short reason of up to 500 characters.']);
  }
  assert.equal(await count(db,'training_approvals','reopened_at IS NULL'),1);
  const opened=await reopen(db,tokens.riley,id,await revOf(db,id),'Synthetic: lid technique slipped');
  assert.equal(opened.status,200,opened.body?.error);
  const {rows:[closed]}=await db.query('SELECT reopened_at,reopen_reason FROM orientation.training_approvals WHERE assignment_id=$1',[id]);
  assert.ok(closed.reopened_at instanceof Date);
  assert.equal(closed.reopen_reason,'Synthetic: lid technique slipped');
  const again=await reopen(db,tokens.riley,id,await revOf(db,id),'Synthetic: again');
  assert.deepEqual([again.status,again.body.error],[409,'This station is not signed off.']);
  assert.equal((await approve(db,tokens.riley,id,await revOf(db,id),'Synthetic: re-checked')).status,200);
  assert.deepEqual([await count(db,'training_approvals'),await count(db,'training_approvals','reopened_at IS NULL')],[2,1]);
  // Approvals and their reopen are never edited or deleted.
  await assert.rejects(db.query('DELETE FROM orientation.training_approvals WHERE assignment_id=$1',[id]));
  await assert.rejects(db.query("UPDATE orientation.training_approvals SET reason='edited' WHERE assignment_id=$1",[id]));
});

test('moving a card to Done or the Wrap-up talk records no evidence, and the review lane takes no cards (B04, E6)',async t=>{
  const {db,tokens,assignments}=await trainingDatabase(t);
  const id=assignments.lobby;
  const before=(await read(db,tokens.riley,'assignment',{id})).body.assignment;
  for(const stage of [ids.lane.done,ids.lane['wrap-up']]){
    const moved=await write(db,tokens.alex,'move',{assignmentId:id,stage,expectedRev:await revOf(db,id)});
    assert.deepEqual([moved.status,moved.body.assignment?.stage],[200,stage]);
  }
  const after=(await read(db,tokens.riley,'assignment',{id})).body.assignment;
  assert.deepEqual([after.counts,after.ready,after.approved,after.observations],[before.counts,false,null,[]]);
  assert.deepEqual([await count(db,'training_observations'),await count(db,'training_approvals')],[0,0]);
  const review=await write(db,tokens.alex,'move',{assignmentId:id,stage:ids.lane.pairing,expectedRev:await revOf(db,id)});
  assert.deepEqual([review.status,review.body.error],[409,'Cards can\'t go in this lane yet.']);
  // The board shows the review lane, but says it takes no cards. The library and archive never show.
  const lanes=(await read(db,tokens.alex,'board')).body.lanes;
  assert.equal(lanes.find(l=>l.id===ids.lane.pairing).takesCards,false);
  assert.ok(!lanes.some(l=>[ids.lane.library,ids.lane.old].includes(l.id)));
  // Nothing can be assigned to the review lane, under either id.
  for(const station of [ids.lane.pairing,stationId(ids.lane.pairing),stationId(ids.lane.done)]){
    const result=await write(db,tokens.riley,'assign',{action:'create',personId:(await read(db,tokens.maya,'today')).body.mine[0].person.id,station});
    assert.deepEqual([result.status,result.body.error],[404,'That station is not available to assign.']);
  }
});

test('two leaders signing off at once produce one clearance, and the index refuses a second active one (B07)',{skip:postgresSkip},async t=>{
  const {db,tokens,assignments}=await trainingDatabase(t,{engine:'postgres'});
  const id=assignments.shakes;
  await allOnOwn(db,tokens.alex,id,steps.shakes);
  const rev=await revOf(db,id);
  const results=await released(db,id,2,[()=>approve(db,tokens.riley,id,rev),()=>approve(db,tokens.owner,id,rev)]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  const lost=results.find(r=>r.status===409);
  assert.deepEqual(lost.body.current.since.map(e=>e.kind),['approve']);
  assert.ok(lost.body.current.approved);
  assert.deepEqual([await count(db,'training_approvals','assignment_id=$1',[id]),await count(db,'training_events',"kind='approve'")],[1,1]);
  // Even a write that skipped the handler cannot add a second active approval.
  await assert.rejects(db.query(`INSERT INTO orientation.training_approvals(assignment_id,version_id,approved_by,reason,evidence)
    SELECT assignment_id,version_id,approved_by,'Synthetic duplicate','[]' FROM orientation.training_approvals WHERE assignment_id=$1`,[id]),
    {code:'23505'});
});

test('Day One and Lobby share checklists but hold separate evidence (E3)',async t=>{
  const {db,tokens,assignments}=await trainingDatabase(t);
  const dining=ids.step('dining',1);
  assert.equal((await observe(db,tokens.alex,assignments.dayOne,dining,3)).status,200);
  const status=async id=>(await read(db,tokens.riley,'assignment',{id})).body.assignment.sections
    .flatMap(s=>s.steps).find(s=>s.key===dining).status;
  assert.deepEqual([await status(assignments.dayOne),await status(assignments.lobby)],['on_own','awaiting']);
  for(const step of steps.dayOne)await observe(db,tokens.alex,assignments.dayOne,step,3);
  assert.equal((await approve(db,tokens.riley,assignments.dayOne,await revOf(db,assignments.dayOne))).status,200);
  // Finishing day one gives no credit at Lobby.
  const lobby=(await read(db,tokens.riley,'assignment',{id:assignments.lobby})).body.assignment;
  assert.deepEqual([lobby.ready,lobby.approved,lobby.counts.onOwn],[false,null,0]);
  const refused=await approve(db,tokens.riley,assignments.lobby,await revOf(db,assignments.lobby));
  assert.equal(refused.status,409);
});

// Every response a learner or trainer can ask for.
async function everyResponse(db,tokens,assignments,label){
  const out=[await read(db,tokens[label],'today'),await read(db,tokens[label],'board')];
  for(const id of Object.values(assignments))out.push(await read(db,tokens[label],'assignment',{id}));
  return out;
}

test('the restricted leadership track never reaches a learner or trainer, and cannot be assigned or published (E1)',async t=>{
  const {db,tokens,people,assignments}=await trainingDatabase(t);
  const restricted=[ids.card.leadership,ids.checklist.money,ids.checklist.close];
  for(const label of ['maya','alex','jo','sam','riley']){
    const text=JSON.stringify(await everyResponse(db,tokens,assignments,label));
    assert.ok(!text.includes(restrictedCanary),label);
    for(const id of restricted)assert.ok(!text.includes(id),label);
  }
  // Not as a card, a checklist, or a made-up station built from either.
  for(const station of [...restricted,stationId(ids.card.leadership),stationId('checklist:'+ids.checklist.money)]){
    const result=await write(db,tokens.owner,'assign',{action:'create',personId:people.maya,station});
    assert.deepEqual([result.status,result.body.error],[404,'That station is not available to assign.']);
  }
  const published=await write(db,tokens.owner,'templates',{action:'publish',importIds:restricted,reason:'Synthetic attempt'});
  assert.deepEqual([published.status,published.body.published],[200,0]);
  assert.equal(await count(db,'training_latest',"namespace='restricted' AND published"),0);
  // The owner's template status still counts it, so it is never lost.
  const status=await write(db,tokens.owner,'templates',{action:'status'});
  assert.ok(status.body.objects.some(o=>o.namespace==='restricted'&&o.objects===2&&o.kind==='checklist'));
});

test('an unrelated trainer gets 404 with no data, and Cash Cart needs a leader over the whole area (E2)',async t=>{
  const {db,tokens,people,assignments}=await trainingDatabase(t);
  for(const id of Object.values(assignments)){
    const result=await read(db,tokens.sam,'assignment',{id});
    assert.deepEqual([result.status,result.body],[404,{error:'Assignment not found.'}]);
    assert.equal((await observe(db,tokens.sam,id,steps.shakes[0],3)).status,404);
  }
  assert.deepEqual((await read(db,tokens.sam,'board')).body.cards,[]);
  // A leader granted only the Cash Cart station cannot assign it; Riley, over front of house, can.
  const {rows:[cash]}=await db.query('SELECT key FROM orientation.training_sources WHERE import_id=$1',[stations.cash]);
  await db.query(`INSERT INTO orientation.grants(person_id,role,scope_kind,scope_key,granted_by,reason)
    VALUES ($1,'shift_leader','station',$2,$3,'Synthetic station-only leader')`,[people.jo,cash.key,people.owner]);
  const narrow=await write(db,tokens.jo,'assign',{action:'create',personId:people.maya,station:stations.cash});
  assert.deepEqual([narrow.status,narrow.body.error],[403,'Only a leader over this whole area can assign this station.']);
  const made=await write(db,tokens.riley,'assign',{action:'create',personId:people.maya,station:stations.cash});
  assert.equal(made.status,200,made.body?.error);
  // The cash, key-custody and alarm steps are on that assignment only, never on the order-taking station.
  const cashSteps=[1,2,3].map(n=>ids.step('cash',n));
  const card=(await read(db,tokens.riley,'assignment',{id:made.body.assignment.id})).body.assignment;
  assert.deepEqual(card.sections.flatMap(s=>s.steps).map(s=>s.key),cashSteps);
  const register=await write(db,tokens.riley,'assign',{action:'create',personId:people.maya,station:stations.register});
  const text=JSON.stringify((await read(db,tokens.riley,'assignment',{id:register.body.assignment.id})).body);
  assert.ok(cashSteps.every(key=>!text.includes(key)));
  // Dishes is a kitchen station: Riley (front of house) cannot assign it. Cleaning is a shift duty.
  assert.equal((await write(db,tokens.riley,'assign',{action:'create',personId:people.maya,station:stations.dish})).status,403);
  const cleaning=await write(db,tokens.riley,'assign',{action:'create',personId:people.maya,station:stations.cleaning});
  assert.equal(cleaning.status,200);
  const duty=(await read(db,tokens.riley,'assignment',{id:cleaning.body.assignment.id})).body.assignment.station;
  assert.equal(duty.duty,'shift');
});
