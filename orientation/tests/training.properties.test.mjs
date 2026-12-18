// D03: bounded property checks over course progress, observations, imports and
// role combinations. Each test prints its seed and bounds (see property.mjs).
// They are finite checks over generated cases, not a proof. All data is synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import {latestByStep,progress,statusOf} from '../server/training-rules.js';
import {bodyHash,planImport} from '../server/template-plan.js';
import {writePlan} from '../server/templates.js';
import {ids,restrictedCanary,syntheticBoard,syntheticInventory} from '../../staging/synthetic-board.mjs';
import {caseRandom,printBounds,propertySeed,where} from './support/property.mjs';
import {call,signIn} from './support/fixtures.mjs';
import {personOf,videoDatabase,videoVersion} from './support/video.mjs';
import {assignVersion,writeVersion} from '../server/course-versions.js';
import {syntheticVideoCourse} from '../../staging/video-course.mjs';
import {observe,read,revOf,steps,trainingDatabase,write} from './support/training.mjs';

test('D03: interleaved course versions advance only on current, in-order passes',async t=>{
  const {db,course}=await videoDatabase(t);
  const email='alex@example.invalid',token=await signIn(db,email),personId=await personOf(db,email);
  const versions=[videoVersion,'synthetic-video-2'],next=[0,0];
  await writeVersion(db,{...syntheticVideoCourse({version:versions[1]}),reason:'Synthetic second pin'});
  const {steps,acknowledgments}=course.manifest;
  const label='course-progress',last=steps.length-1;
  const order=caseRandom(propertySeed,label,0).shuffle(steps.flatMap(()=>[0,1]));
  printBounds(t,label,{cases:order.length,versions:2,steps:steps.length,stalePerCase:1,replays:1,missesPerQuiz:1});
  const send=body=>call(db,'progress',{token,body});
  for(const [k,index] of order.entries()){
    const r=caseRandom(propertySeed,label,k+1),at=where(label,k);
    const cycleKey=versions[index],step=next[index];
    await assignVersion(db,{personId,version:cycleKey,reason:'Synthetic switch'});
    const attempt=pos=>({id:r.uuid(),cycleKey,step:pos,answer:steps[pos].answer,agreed:acknowledgments.map(()=>true)});
    const rejected=[{...attempt(step),cycleKey:versions[1-index]}];
    if(step<last)rejected.push(attempt(r.int(step+1,last)));
    for(const body of r.shuffle(rejected))assert.equal((await send(body)).status,409,at);
    if(steps[step].kind==='quiz'){
      const miss=attempt(step);
      miss.answer=(miss.answer+r.int(1,steps[step].choices.length-1))%steps[step].choices.length;
      const wrong=await send(miss);
      assert.deepEqual([wrong.status,wrong.body.passed,wrong.body.next],[200,false,step],at);
    }
    const saved=attempt(step),result=await send(saved);
    next[index]++;
    assert.deepEqual([result.status,result.body.passed,result.body.next],[200,true,next[index]],at);
    assert.deepEqual((await send(saved)).body,result.body,at);
    const resumed=(await call(db,'course',{token})).body;
    assert.deepEqual([resumed.cycleKey,resumed.initial,!!resumed.signoff],[cycleKey,next[index],step===last],at);
  }
  for(const version of versions){
    const {rows}=await db.query(`SELECT step,passed FROM orientation.activity
      WHERE email=$1 AND version=$2 ORDER BY step,passed`,[email,version]);
    const expected=steps.flatMap(({kind},step)=>kind==='quiz'?[{step,passed:false},{step,passed:true}]:[{step,passed:true}]);
    assert.deepEqual(rows,expected,where(label,order.length-1));
  }
});

const base=Date.parse('2027-01-04T15:00:00.000Z');
const stepKey=r=>'step_'+r.uuid().replace(/-/g,'');
// A random history: instants fall on six minutes, so ties are common, and about
// a third of rows correct an earlier, still-effective row on the same step.
function history(r,keys,size){
  const rows=[],corrected=new Set();
  for(let i=0;i<size;i++){
    const step=r.pick(keys);
    const open=rows.filter(o=>o.step===step&&o.level!==null&&!corrected.has(o.id));
    const corrects=open.length&&r.chance(0.3)?r.pick(open).id:null;
    if(corrects)corrected.add(corrects);
    rows.push({id:r.uuid(),step,level:corrects&&r.chance(0.3)?null:r.int(1,3),observedAt:new Date(base+r.int(0,5)*60_000).toISOString(),corrects});
  }
  return rows;
}
const sectionsOf=keys=>[{checklist:'synthetic',steps:keys.map(key=>({key,title:'Synthetic step'}))}];
const view=(sections,rows)=>{
  const {steps:list,counts,ready}=progress(sections,rows);
  return {steps:list.map(s=>[s.key,s.status,s.latest?.id??null]),counts,ready};
};

test('a step\'s state depends only on which observations exist, never on the order they arrive',t=>{
  const bounds={cases:500,steps:'1-4',observations:'0-14',shuffles:3,instants:6};
  printBounds(t,'observation-order',bounds);
  for(let k=0;k<bounds.cases;k++){
    const r=caseRandom(propertySeed,'observation-order',k),at=where('observation-order',k);
    const keys=Array.from({length:r.int(1,4)},()=>stepKey(r));
    const sections=sectionsOf(keys),rows=history(r,keys,r.int(0,14));
    const expected=view(sections,rows);
    for(let s=0;s<bounds.shuffles;s++)assert.deepEqual(view(sections,r.shuffle(rows)),expected,at);
    const {counts,ready}=expected;
    assert.equal(counts.onOwn+counts.again+counts.awaiting,counts.steps,at);
    assert.equal(ready,counts.onOwn===counts.steps,at);
    // The latest is effective, and no effective row on its step is later, or as late with a lower level.
    const corrected=new Set(rows.map(o=>o.corrects).filter(Boolean));
    for(const [step,latest] of latestByStep(rows)){
      assert.ok(!corrected.has(latest.id),at);
      for(const o of rows.filter(o=>o.step===step&&o.level!==null&&!corrected.has(o.id))){
        assert.ok(o.observedAt<latest.observedAt||(o.observedAt===latest.observedAt&&o.level>=latest.level),at);
      }
    }
    // A newer observation decides its own step and leaves the others alone.
    const step=r.pick(keys),level=r.int(1,3);
    const newer=[...rows,{id:r.uuid(),step,level,observedAt:new Date(base+3600_000).toISOString(),corrects:null}];
    const after=view(sections,newer);
    for(const [i,[key,status]] of after.steps.entries()){
      assert.equal(status,key===step?statusOf({level}):expected.steps[i][1],at);
    }
  }
});

test('the database picks the same latest observation as the server, and the card shows it',async t=>{
  const bounds={cases:40,steps:3,observations:'1-12',instants:6};
  printBounds(t,'observation-sql',bounds);
  const {db,tokens,people,assignments}=await trainingDatabase(t);
  const id=assignments.shakes,client=await db.connect();
  const sections=sectionsOf(steps.shakes);
  try{
    for(let k=0;k<bounds.cases;k++){
      const r=caseRandom(propertySeed,'observation-sql',k),at=where('observation-sql',k);
      const rows=history(r,steps.shakes,r.int(1,12));
      await client.query('BEGIN');
      try{
        for(const o of rows){
          await client.query(`INSERT INTO orientation.training_observations(id,assignment_id,step,performer,observer,observed_at,level,corrects)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,[o.id,id,o.step,people.maya,people.alex,o.observedAt,o.level,o.corrects]);
        }
        // The order remindersBetween uses.
        const {rows:sql}=await client.query(`SELECT DISTINCT ON (step) step,id FROM orientation.training_effective_observations
          WHERE assignment_id=$1 ORDER BY step,observed_at DESC,level ASC,id DESC`,[id]);
        const latest=latestByStep(rows);
        assert.deepEqual(Object.fromEntries(sql.map(row=>[row.step,row.id])),
          Object.fromEntries([...latest].map(([step,o])=>[step,o.id])),at);
        // The leader's card, read through the handler, agrees step by step.
        const card=(await read(db,tokens.riley,'assignment',{id})).body.assignment;
        const expected=view(sections,rows);
        assert.deepEqual(card.counts,expected.counts,at);
        assert.deepEqual(card.sections[0].steps.map(s=>[s.key,s.status,s.level]),
          expected.steps.map(([key,status])=>[key,status,latest.get(key)?.level??null]),at);
      }finally{await client.query('ROLLBACK')}
    }
  }finally{client.release()}
  assert.equal((await db.query('SELECT count(*)::int AS n FROM orientation.training_observations')).rows[0].n,0);
});

// --- Import permutations ----------------------------------------------------

const importedState=async client=>({
  sources:(await client.query('SELECT import_id,kind,namespace,key FROM orientation.training_sources ORDER BY import_id')).rows,
  latest:(await client.query('SELECT import_id,version,body_hash,retired,published FROM orientation.training_latest ORDER BY import_id')).rows,
});
// Inside one rolled-back transaction, so every case starts from the same database.
async function rolledBack(db,fn){
  const client=await db.connect();
  try{await client.query('BEGIN');return await fn(client)}finally{await client.query('ROLLBACK');client.release()}
}
// Orders the source does not give meaning to: lanes are placed by position,
// templates and decisions are looked up by key, a repeated card is dropped.
function permuted(r){
  const board=syntheticBoard();
  board.templates.lists[0].cards=r.shuffle(board.templates.lists[0].cards);
  board.map.lists=r.shuffle(board.map.lists);
  board.map.templates=r.shuffle(board.map.templates);
  board.decisions.stations=r.shuffle(board.decisions.stations);
  return board;
}
// Lanes that can go without breaking a decision (the register lane holds Cash Cart).
const droppable=['shakes','fries','prep','day-one','lobby','pairing','wrap-up','done','old'];
function edited(edits){
  const board=syntheticBoard();
  const lists=board.templates.lists[0].cards.flatMap(c=>c.checklists);
  for(const [kind,pick] of edits){
    if(kind==='rename'){const list=lists[pick%lists.length];list.steps[pick%list.steps.length].title+=' (renamed)'}
    if(kind==='reorder'){const list=lists[pick%lists.length];list.steps.reverse()}
    if(kind==='retire'){const lane=ids.lane[droppable[pick%droppable.length]];board.map.lists=board.map.lists.filter(l=>l.importId!==lane)}
  }
  // The duplicate card must stay identical to its first copy.
  const cards=board.templates.lists[0].cards;cards[cards.length-1]=structuredClone(cards[0]);
  return board;
}

test('an import is the same whatever order the source lists things in, and a permuted reimport writes nothing',async t=>{
  const bounds={cases:60,shuffled:'cards,lanes,templates,decisions'};
  printBounds(t,'import-permutation',bounds);
  const {db}=await trainingDatabase(t,{training:false});
  const original=await rolledBack(db,async client=>{await writePlan(client,planImport(syntheticBoard()));return importedState(client)});
  for(let k=0;k<bounds.cases;k++){
    const r=caseRandom(propertySeed,'import-permutation',k),at=where('import-permutation',k);
    const board=permuted(r);
    assert.deepEqual(planImport(board).counts,syntheticInventory,at);
    await rolledBack(db,async client=>{
      const first=await writePlan(client,planImport(board));
      assert.equal(first.written,40,at);
      assert.deepEqual(await importedState(client),original,at);
      assert.equal((await writePlan(client,planImport(permuted(r)))).written,0,at);
      assert.equal((await writePlan(client,planImport(syntheticBoard()))).written,0,at);
    });
  }
});

test('any run of renames, reorders and retirements versions exactly what changed, and repeating it writes nothing',async t=>{
  const bounds={cases:40,edits:'1-4',kinds:'rename,reorder,retire'};
  printBounds(t,'import-edits',bounds);
  const {db}=await trainingDatabase(t,{training:false});
  for(let k=0;k<bounds.cases;k++){
    const r=caseRandom(propertySeed,'import-edits',k),at=where('import-edits',k);
    await rolledBack(db,async client=>{
      await writePlan(client,planImport(syntheticBoard()));
      const edits=[];
      for(let n=r.int(1,4);n>0;n--){
        edits.push([r.pick(['rename','reorder','retire']),r.int(0,99)]);
        const before=await importedState(client);
        const plan=planImport(edited(edits));
        const result=await writePlan(client,plan);
        const after=await importedState(client);
        // Every planned object's newest version holds its planned body; anything the board dropped is retired.
        const planned=new Map(plan.objects.map(o=>[o.importId,bodyHash(o.body)]));
        for(const row of after.latest){
          if(planned.has(row.import_id))assert.equal(row.body_hash,planned.get(row.import_id),at);
          else assert.equal(row.retired,true,at);
        }
        // An object gains a version only when it changed, one version per change, and it starts as a draft.
        const prior=new Map(before.latest.map(row=>[row.import_id,row]));
        let grew=0;
        for(const row of after.latest){
          const was=prior.get(row.import_id);
          assert.ok(row.version===was.version||row.version===was.version+1,at);
          if(row.version>was.version){grew++;assert.equal(row.published,false,at)}
          else assert.equal(row.body_hash,was.body_hash,at);
        }
        assert.equal(result.written,grew,at);
        assert.equal((await writePlan(client,planImport(edited(edits)))).written,0,at);
      }
    });
  }
});

// --- Role combinations ------------------------------------------------------

// A pure model of who sees an assignment, written from the spec rather than the
// SQL: a leader (shift_leader, owner) whose live grant covers the station leads
// it; anyone on its current staff whose live staff grant covers it trains it;
// everyone else gets nothing. Capabilities come from roles at any scope.
const leadRoles=new Set(['shift_leader','owner']),staffRoles=new Set(['trainer','shift_leader','owner']);
const coversStation=(grant,station)=>grant.scope==='restaurant'||(grant.scope==='area'&&station.areas.includes(grant.key))
  ||(grant.scope==='station'&&grant.key===station.key);
function expectedAccess(grants,staffOn,stationsById){
  const live=grants.filter(g=>g.state==='active');
  const lead=live.some(g=>leadRoles.has(g.role)),observe=live.some(g=>['trainer','owner'].includes(g.role));
  const views=new Map();
  for(const [id,station] of stationsById){
    const covered=roles=>live.some(g=>roles.has(g.role)&&coversStation(g,station));
    views.set(id,covered(leadRoles)?'lead':staffOn.has(id)&&covered(staffRoles)?'staff':null);
  }
  return {lead,staff:lead||observe,views};
}
// A grant the database accepts: owners and admins hold the whole restaurant.
function randomGrant(r,keys){
  // Trainers weighted up, so the staff path is well exercised, not just reached.
  const role=r.pick(['learner','trainer','trainer','trainer','shift_leader','owner','admin']);
  const scope=['owner','admin'].includes(role)?'restaurant':r.pick(['restaurant','area','area','station','station']);
  const key=scope==='restaurant'?'':scope==='area'?r.pick(['front-of-house','kitchen']):r.pick(keys);
  return {role,scope,key,state:r.pick(['active','active','active','revoked','expired'])};
}

test('across random grant and staffing combinations, every op agrees with the access model and never leaks',async t=>{
  const bounds={cases:60,grants:'0-3',roles:5,trainerWeight:'3/7',scopes:'restaurant,area,station',states:'active,revoked,expired',staffed:'1-3'};
  printBounds(t,'role-combinations',bounds);
  const {db,people,assignments}=await trainingDatabase(t);
  const {rows}=await db.query(`SELECT a.id,s.key,v.body FROM orientation.training_assignments a
    JOIN orientation.training_sources s ON s.import_id=a.station JOIN orientation.training_versions v ON v.id=a.version_id`);
  const stationsById=new Map(rows.map(row=>[row.id,{key:row.key,areas:row.body.areas,
    steps:row.body.sections.flatMap(section=>section.steps.map(step=>step.key))}]));
  assert.deepEqual(new Set(stationsById.keys()),new Set(Object.values(assignments)));
  const keys=[...new Set(rows.map(row=>row.key)),'synthetic-elsewhere'];
  const seen={lead:0,staff:0,none:0};
  for(let k=0;k<bounds.cases;k++){
    const r=caseRandom(propertySeed,'role-combinations',k),at=where('role-combinations',k);
    const email=`property-${k}@example.invalid`;
    await db.query("INSERT INTO orientation.accounts(email,display_name) VALUES ($1,'Synthetic Property Person')",[email]);
    const person=(await db.query('SELECT person_id FROM orientation.logins WHERE email=$1 AND valid_until IS NULL',[email])).rows[0].person_id;
    const grants=Array.from({length:r.int(0,3)},()=>randomGrant(r,keys));
    for(const g of grants){
      const {rows:[made]}=await db.query(`INSERT INTO orientation.grants(person_id,role,scope_kind,scope_key,granted_by,reason,valid_from,valid_until)
        VALUES ($1,$2,$3,$4,$5,'Synthetic property grant',${g.state==='expired'?"now()-interval '2 hours',now()-interval '1 hour'":'now(),NULL'})
        RETURNING id`,[person,g.role,g.scope,g.key,people.owner]);
      if(g.state==='revoked')await db.query("INSERT INTO orientation.grant_revocations(grant_id,revoked_by,reason) VALUES ($1,$2,'Synthetic')",[made.id,people.owner]);
    }
    // Staffed on some assignments; on one of those, perhaps removed again.
    const staffOn=new Set();
    for(const id of r.shuffle([...stationsById.keys()]).slice(0,r.int(1,3))){
      const {rows:[staff]}=await db.query('INSERT INTO orientation.training_staff(assignment_id,person_id,added_by) VALUES ($1,$2,$3) RETURNING id',
        [id,person,people.owner]);
      if(r.chance(0.25))await db.query("INSERT INTO orientation.training_staff_removals(staff_id,removed_by,reason) VALUES ($1,$2,'Synthetic')",[staff.id,people.owner]);
      else staffOn.add(id);
    }
    const model=expectedAccess(grants,staffOn,stationsById);
    const token=await signIn(db,email);
    const responses=[];
    const today=await read(db,token,'today');responses.push(today);
    const byView=view=>[...model.views].filter(([,v])=>v===view).map(([id])=>id).sort();
    const idsOf=list=>(list||[]).map(c=>c.id).sort();
    assert.deepEqual(idsOf(today.body.mine),[],at);
    if(model.staff)assert.deepEqual([idsOf(today.body.training),idsOf(today.body.leading)],[byView('staff'),byView('lead')],at);
    else assert.deepEqual(Object.keys(today.body),['mine'],at);
    const board=await read(db,token,'board');responses.push(board);
    if(model.staff)assert.deepEqual(idsOf(board.body.cards),[...byView('staff'),...byView('lead')].sort(),at);
    else assert.equal(board.status,403,at);
    for(const [id,view] of model.views){
      seen[view||'none']++;
      const card=await read(db,token,'assignment',{id});responses.push(card);
      if(view)assert.deepEqual([card.status,card.body.assignment.view],[200,view],at);
      else assert.deepEqual([card.status,card.body],[404,{error:'Assignment not found.'}],at);
      // Levels 1 and 2 only, so no case ever completes a station.
      const observed=await observe(db,token,id,r.pick(stationsById.get(id).steps),r.int(1,2));
      assert.equal(observed.status,!model.staff?403:view?200:404,at);
      const approved=await write(db,token,'approve',{assignmentId:id,reason:'Synthetic',expectedRev:await revOf(db,id)});
      assert.equal(approved.status,!model.lead?403:view==='lead'?409:view==='staff'?403:404,at);
      if(view==='lead')assert.match(approved.body.error,/level 3/,at);
    }
    for(const response of responses)assert.ok(!JSON.stringify(response.body).includes(restrictedCanary),at);
  }
  t.diagnostic(`property role-combinations: assignment views lead=${seen.lead} staff=${seen.staff} none=${seen.none}`);
  // Every outcome was exercised, so the bounds are not vacuous.
  assert.ok(seen.lead>0&&seen.staff>0&&seen.none>0);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM orientation.training_approvals')).rows[0].n,0);
});
