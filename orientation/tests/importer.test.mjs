// B01, B03: the template importer on a synthetic board with the real snapshot's
// shape (archived lane, duplicate card and link, fractional positions, checked
// steps, a restricted card). Everything here is synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {planImport} from '../server/template-plan.js';
import {importTemplates,previewImport} from '../server/templates.js';
import {ids,restrictedCanary,syntheticBoard,syntheticId,syntheticInventory} from '../../staging/synthetic-board.mjs';
import {freshPostgres,postgresSkip} from './support/postgres.mjs';
import {count,observe,read,revOf,stations,trainingDatabase,write} from './support/training.mjs';
import {migrate} from '../server/migrate.js';

const tables=['training_sources','training_versions','training_publications'];
const sizes=async db=>Object.fromEntries(await Promise.all(tables.map(async t=>[t,await count(db,t)])));
const objectsOf=(plan,kind)=>plan.objects.filter(o=>o.kind===kind);
const checklistIn=(board,id)=>board.templates.lists[0].cards.flatMap(c=>c.checklists).filter(c=>c.importId===id);
const publish=(db,tokens)=>write(db,tokens.owner,'templates',{action:'publish',board:ids.lane.library,reason:'Synthetic publish'});
// Riley (front-of-house leader) assigns Maya to a station and puts Alex on it.
async function assignMaya({db,tokens,people},station){
  const made=await write(db,tokens.riley,'assign',{action:'create',personId:people.maya,station});
  assert.equal(made.status,200,made.body?.error);
  const id=made.body.assignment.id;
  const staffed=await write(db,tokens.riley,'assign',{action:'staff',assignmentId:id,personId:people.alex});
  assert.equal(staffed.status,200,staffed.body?.error);
  return id;
}
const cardOf=async({db,tokens},id,who='alex')=>(await read(db,tokens[who],'assignment',{id})).body.assignment;
const stepIn=(card,key)=>card.sections.flatMap(s=>s.steps).find(s=>s.key===key);
// Alex sees every step on their own, then Riley signs off.
async function signOff(ctx,id){
  for(const step of (await cardOf(ctx,id)).sections.flatMap(s=>s.steps)){
    assert.equal((await observe(ctx.db,ctx.tokens.alex,id,step.key,3)).status,200);
  }
  const approved=await write(ctx.db,ctx.tokens.riley,'approve',{assignmentId:id,reason:'Synthetic sign-off',expectedRev:await revOf(ctx.db,id)});
  assert.equal(approved.status,200,approved.body?.error);
}
const changes=result=>result.changed.map(c=>`${c.action} ${c.kind} ${c.from}->${c.to}`).sort();

test('the synthetic board plans to its inventory, in source order and with source wording (B01)',()=>{
  const board=syntheticBoard();
  const plan=planImport(board);
  assert.deepEqual(plan.counts,syntheticInventory);
  // Lanes in board order, fractional positions included; the archived lane is kept as a reference.
  const lanes=objectsOf(plan,'lane');
  assert.deepEqual(lanes.map(l=>l.body.position),[1,2,2.5,3,4,5,6,7,8,8.25,9.125]);
  assert.deepEqual(lanes.map(l=>l.body.title),board.map.lists.map(l=>l.title));
  assert.equal(lanes.find(l=>l.importId===ids.lane.old).body.role,'archived');
  // Steps keep their order and exact titles; a checked box never becomes progress.
  const source=checklistIn(board,ids.checklist.register)[0];
  const planned=objectsOf(plan,'checklist').find(c=>c.importId===ids.checklist.register);
  assert.deepEqual(planned.body.steps,source.steps.map(s=>({key:s.importId,title:s.title})));
  assert.ok(!JSON.stringify(plan.objects).includes('"completed"'));
  // Repeated step titles are expected: identity is the key.
  const shared=objectsOf(plan,'checklist').flatMap(c=>c.body.steps).filter(s=>s.title==='Synthetic shared step');
  assert.equal(new Set(shared.map(s=>s.key)).size,2);
  // E1: the leadership card and its checklists are restricted, and no station holds them.
  assert.deepEqual(plan.objects.filter(o=>o.namespace==='restricted').map(o=>o.kind).sort(),['checklist','checklist','template']);
  assert.ok(!JSON.stringify(objectsOf(plan,'station')).includes(restrictedCanary));
});

test('the owner decisions place every checklist: E2, E3 and E6',()=>{
  const plan=planImport(syntheticBoard());
  const station=source=>objectsOf(plan,'station').find(s=>s.importId===source).body;
  // E2: Dishes is a kitchen station with no lane; Cash Cart sits under order taking and
  // needs a leader over the whole area; Cleaning is a shift duty.
  assert.deepEqual([station(stations.dish).lane,station(stations.dish).areas],[null,['kitchen']]);
  assert.deepEqual([station(stations.cash).lane,station(stations.cash).assignScope],[ids.lane.register,'area']);
  assert.equal(station(stations.cleaning).duty,'shift');
  // E3: Day One and Lobby are separate stations, even though they share checklists.
  assert.notEqual(stations.dayOne,stations.lobby);
  assert.deepEqual(station(stations.lobby).sections.map(s=>s.checklist),[ids.checklist.hosting,ids.checklist.dining]);
  // E6: the review lane takes no cards and the two workflow lanes grant no credit.
  const role=id=>objectsOf(plan,'lane').find(l=>l.importId===id).body.role;
  assert.deepEqual([role(ids.lane.pairing),role(ids.lane['wrap-up']),role(ids.lane.done)],['review','workflow','workflow']);
  assert.ok(objectsOf(plan,'station').every(s=>![ids.lane.pairing,ids.lane['wrap-up'],ids.lane.done].includes(s.body.lane)));
});

test('a repeated card that differs, a restricted link and an unknown purpose are refused without quoting text',()=>{
  const differs=syntheticBoard();
  differs.templates.lists[0].cards.at(-1).title='Changed';
  const restricted=syntheticBoard();
  restricted.map.lists.find(l=>l.importId===ids.lane.fries).proposedChecklistKeys.push(ids.checklist.money);
  const unknown=syntheticBoard();
  unknown.map.lists[3].proposedPurpose='mystery';
  for(const board of [differs,restricted,unknown]){
    assert.throws(()=>planImport(board),error=>error.code==='ORIENTATION_IMPORT'&&!/Synthetic|Changed/.test(error.message));
  }
});

test('an import lands every object as a draft; dry run and identical reimport write nothing (B03)',async t=>{
  const {db}=await trainingDatabase(t,{training:false});
  const plan=planImport(syntheticBoard());
  const preview=await previewImport(db,plan);
  assert.deepEqual(preview.totals.create,{lane:11,template:4,checklist:12,station:11});
  assert.deepEqual(await sizes(db),{training_sources:0,training_versions:0,training_publications:0});
  const first=await importTemplates(db,plan);
  // 38 objects; the Shakes checklist and station carry the curbside rewording as version 2.
  assert.equal(first.written,40);
  assert.deepEqual((await db.query('SELECT DISTINCT published FROM orientation.training_latest')).rows,[{published:false}]);
  const before=await sizes(db);
  const again=await previewImport(db,planImport(syntheticBoard()));
  assert.deepEqual([again.changed,again.totals.unchanged],[[],{lane:11,template:4,checklist:12,station:11}]);
  const second=await importTemplates(db,planImport(syntheticBoard()));
  assert.deepEqual([second.written,second.changed],[0,[]]);
  assert.deepEqual(await sizes(db),before);
});

async function importAndPublish(ctx,board){
  const result=await importTemplates(ctx.db,planImport(board));
  const published=await publish(ctx.db,ctx.tokens);
  assert.equal(published.status,200,published.body?.error);
  return result;
}
const keyOf=async(db,id)=>(await db.query('SELECT key FROM orientation.training_sources WHERE import_id=$1',[id])).rows[0].key;
const draft=async(db,id)=>!(await db.query('SELECT published FROM orientation.training_latest WHERE import_id=$1',[id])).rows[0].published;

test('rename, reorder and retire each write a new draft version, and an old assignment keeps its version (B03)',async t=>{
  const ctx=await trainingDatabase(t,{training:false});
  const {db,tokens,people}=ctx;
  await importAndPublish(ctx,syntheticBoard());
  const old=await assignMaya(ctx,stations.register);
  const original=await cardOf(ctx,old);
  const sourceKeys=[1,2,3].map(n=>ids.step('register',n));
  const laneKey=await keyOf(db,ids.lane.register);
  const register=board=>checklistIn(board,ids.checklist.register)[0];
  const renamed=board=>{register(board).steps[0].title+=' renamed';board.map.lists.find(l=>l.importId===ids.lane.register).title+=' renamed';return board};
  const reordered=board=>{register(board).steps.reverse();return board};
  const retired=board=>{board.map.lists=board.map.lists.filter(l=>l.importId!==ids.lane.fries);return board};
  const rounds=[[renamed,['version checklist 1->2','version lane 1->2','version station 1->2']],
    [b=>reordered(renamed(b)),['version checklist 2->3','version station 2->3']],
    [b=>retired(reordered(renamed(b))),['retire lane 1->2','retire station 1->2']]];
  for(const [edit,expected] of rounds){
    assert.deepEqual(changes(await importTemplates(db,planImport(edit(syntheticBoard())))),expected);
  }
  // Every change is a draft until the owner publishes it, and a rename keeps the lane's key.
  assert.deepEqual([await draft(db,stations.register),await draft(db,stations.fries),await keyOf(db,ids.lane.register)],[true,true,laneKey]);
  assert.equal((await publish(db,tokens)).status,200);
  // The old assignment still resolves to version 1: source order and source wording.
  const kept=await cardOf(ctx,old);
  assert.deepEqual(kept,{...original,lastObservedAt:kept.lastObservedAt});
  assert.deepEqual([kept.station.version,kept.sections[0].steps.map(s=>s.key),stepIn(kept,sourceKeys[0]).title],
    [1,sourceKeys,'Synthetic register step 1']);
  // A retired station can't be assigned; the next cycle of a live one pins the newest version.
  const fries=await write(db,tokens.owner,'assign',{action:'create',personId:people.maya,station:stations.fries});
  assert.deepEqual([fries.status,fries.body.error],[409,'That station has no published version to assign.']);
  await signOff(ctx,old);
  const next=await write(db,tokens.riley,'assign',{action:'create',personId:people.maya,station:stations.register});
  assert.deepEqual([next.status,next.body.assignment?.cycle],[200,2]);
  const fresh=await cardOf(ctx,next.body.assignment.id,'riley');
  assert.deepEqual([fresh.station.version,fresh.sections[0].steps.map(s=>s.key),stepIn(fresh,sourceKeys[0]).title],
    [3,[...sourceKeys].reverse(),'Synthetic register step 1 renamed']);
});

test('B03: a same-title copy keeps distinct source identities across edits and reimport',async t=>{
  const {db}=await trainingDatabase(t,{training:false});
  const board=syntheticBoard(),cards=board.templates.lists[0].cards;
  const original=cards.find(c=>c.importId===ids.card.hosting);
  const readSource=async id=>(await db.query(
    'SELECT import_id,version_id,version,body FROM orientation.training_latest WHERE import_id=$1',[id])).rows[0];
  await importTemplates(db,planImport(board));
  const before=await readSource(original.importId),list=await readSource(ids.checklist.hosting);

  // A copy has fresh source IDs even when every title matches. The fixture
  // also has a repeated kitchen card with identical IDs, which stays deduped.
  const copy=structuredClone(original),[checklist]=copy.checklists;
  copy.importId=syntheticId('card','hosting-copy');
  checklist.importId=syntheticId('checklist','hosting-copy');
  checklist.steps.forEach((s,i)=>{s.importId=ids.step('hosting-copy',i+1)});
  cards.push(copy);
  board.map.templates.push({...board.map.templates.find(c=>c.importId===original.importId),importId:copy.importId});
  board.decisions.stations.push({checklist:checklist.importId});
  const imported=await importTemplates(db,planImport(board));
  assert.equal(imported.counts.duplicateCards,1);
  assert.deepEqual(changes(imported),['create checklist 0->1','create station 0->1','create template 0->1']);
  const copied=await readSource(copy.importId),copiedList=await readSource(checklist.importId);
  assert.notEqual(copied.version_id,before.version_id);
  assert.deepEqual(copied.body.checklists,[checklist.importId]);
  assert.equal(copiedList.body.template,copy.importId);
  assert.deepEqual(copiedList.body.steps.map(s=>s.key),checklist.steps.map(s=>s.importId));
  assert.ok(copiedList.body.steps.every(s=>!list.body.steps.some(old=>old.key===s.key)));

  checklist.steps[0].title+=' edited copy';
  assert.deepEqual(changes(await importTemplates(db,planImport(board))),['version checklist 1->2','version station 1->2']);
  const edited=await readSource(checklist.importId);
  assert.equal(edited.version,2);
  assert.equal(edited.body.steps[0].key,copiedList.body.steps[0].key);
  assert.equal((await importTemplates(db,planImport(board))).written,0);
  assert.deepEqual(await readSource(copy.importId),copied);
  assert.deepEqual(await readSource(checklist.importId),edited);
  assert.deepEqual(await readSource(original.importId),before);
  assert.deepEqual(await readSource(ids.checklist.hosting),list);
});

test('E9: Shakes v2 names curbside for the owner to review, and a sign-off on v1 keeps the old wording (B03)',async t=>{
  const ctx=await trainingDatabase(t,{training:false});
  const {db,tokens,people}=ctx;
  const unrevised=syntheticBoard();unrevised.decisions.revisions=[];
  await importAndPublish(ctx,unrevised);
  const orderStep=ids.step('shakes',2);
  const old=await assignMaya(ctx,stations.shakes);
  await signOff(ctx,old);
  assert.deepEqual(changes(await importTemplates(db,planImport(syntheticBoard()))),['version checklist 1->2','version station 1->2']);
  assert.equal((await publish(db,tokens)).status,200);
  const signed=await cardOf(ctx,old);
  assert.deepEqual([signed.station.version,stepIn(signed,orderStep).title,signed.approvals.length,stepIn(signed,orderStep).review],
    [1,'Synthetic shake order step',1,undefined]);
  const {rows:[approval]}=await db.query(`SELECT v.version FROM orientation.training_approvals p
    JOIN orientation.training_versions v ON v.id=p.version_id WHERE p.assignment_id=$1`,[old]);
  assert.equal(approval.version,1);
  const next=await write(db,tokens.riley,'assign',{action:'create',personId:people.maya,station:stations.shakes});
  assert.equal(next.status,200,next.body?.error);
  const fresh=await cardOf(ctx,next.body.assignment.id,'riley');
  assert.deepEqual([fresh.station.version,stepIn(fresh,orderStep).title,stepIn(fresh,orderStep).review],
    [2,'Synthetic shake order step, now naming curbside','Owner to confirm the curbside wording']);
  // Maya sees the new wording, never the review note.
  const mine=await cardOf(ctx,next.body.assignment.id,'maya');
  assert.deepEqual([stepIn(mine,orderStep).title,stepIn(mine,orderStep).review],['Synthetic shake order step, now naming curbside',undefined]);
});

const run=promisify(execFile);
const script=fileURLToPath(new URL('../../scripts/import-templates.mjs',import.meta.url));
async function cli(url,args){
  const env={...process.env,ORIENTATION_DATABASE_URL:url};
  delete env.DATABASE_URL;delete env.POSTGRES_URL;
  try{const {stdout,stderr}=await run(process.execPath,[script,...args],{env});return {code:0,stdout,stderr}}
  catch(error){return {code:error.code,stdout:error.stdout,stderr:error.stderr}}
}

test('db:import-templates: a dry run writes nothing, a run writes drafts, a rerun writes nothing, and no title is printed',{skip:postgresSkip},async t=>{
  const {pool,url}=await freshPostgres(t);
  await migrate(pool);
  const dry=await cli(url,['--synthetic','--dry-run']);
  assert.equal(dry.code,0,dry.stderr);
  const preview=JSON.parse(dry.stdout);
  assert.deepEqual([preview.dryRun,preview.totals.create],[true,{lane:11,template:4,checklist:12,station:11}]);
  assert.equal(await count(pool,'training_versions'),0);
  const first=await cli(url,['--synthetic']),again=await cli(url,['--synthetic']);
  assert.equal(JSON.parse(first.stdout).written,40);
  assert.deepEqual([JSON.parse(again.stdout).written,JSON.parse(again.stdout).changed],[0,[]]);
  for(const out of [dry,first,again])assert.ok(!/Synthetic/.test(out.stdout+out.stderr));
  // The real snapshot and decisions are private, so files inside the checkout are refused.
  const inside=await cli(url,['--templates=package.json','--map=package.json','--decisions=package.json']);
  assert.equal(inside.code,1);
  assert.match(inside.stderr,/outside the repository checkout/);
  assert.equal(await count(pool,'training_versions'),40);
});
