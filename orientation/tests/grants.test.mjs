import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {recheckCapability} from '../server/access.js';
import {config} from '../server/course.js';
import {grants} from '../server/grants.js';
import {people} from '../server/people.js';
import {transaction} from '../server/transaction.js';
import {call,commandId,courseVersion,legacyDatabase,signIn,snapshot} from './support/fixtures.mjs';
import {postgresSkip} from './support/postgres.mjs';

const owner='owner@example.invalid',learner='maya@example.invalid',trainer='alex@example.invalid',
  leader='jo@example.invalid',admin='quiet@example.invalid';

// Every manager request, with a body that would succeed for an owner.
const csv='email,name\nnew.person@example.invalid,New Person';
const managerRequests=[
  ['roster',undefined],
  ['signupRequests',undefined],
  ['reviewSignup',{id:'80000000-0000-4000-8000-000000000001',decision:'approve'}],
  ['people',{action:'history',email:learner}],
  ['people',{action:'preview',csv}],
  ['people',{action:'import',csv,previewKey:'0'.repeat(64),sendInvites:true}],
  ['people',{action:'invite',emails:['staged@example.invalid']}],
  ['people',{action:'recertify',people:[{email:learner,cycleKey:courseVersion}]}],
  ...['invite','resend','reset','revoke'].map(action=>['manage',{action,email:'staged@example.invalid',delivery:'email'}]),
  ['identity',{action:'changeLogin',email:learner,newEmail:'maya.new@example.invalid',reason:'Synthetic',commandId:commandId()}],
];
const grantRequests=[
  ['grants',{action:'list'}],
  ['grants',{action:'grant',email:learner,role:'trainer',reason:'Synthetic',commandId:commandId()}],
  ['grants',{action:'grant',email:learner,role:'admin',reason:'Synthetic',commandId:commandId()}],
];

// Applies vercel.json's rewrites, the way a browser path reaches the handler.
const vercel=JSON.parse(await readFile(new URL('../../vercel.json',import.meta.url),'utf8'));
function route(path){
  for(const {source,destination} of vercel.rewrites){
    const pattern=new RegExp('^'+source.replace(/:(\w+)\*/g,'(?<$1>.*)').replace(/:(\w+)(?!\w*>)/g,'(?<$1>[^/]+)')+'$');
    const match=pattern.exec(path);
    if(match)return destination.replace(/:(\w+)\*?/g,(_,name)=>match.groups[name]);
  }
  return path;
}

// A denial says only that access is denied: no rows, names, addresses or counts.
function denied(response,status,label){
  assert.equal(response.status,status,label);
  assert.deepEqual(Object.keys(response.body),['error'],label);
  assert.doesNotMatch(response.body.error,/@|\d{2,}/,label);
  assert.equal(response.headers['cache-control'],'private, no-store',label);
}

async function staffed(t,engine){
  const {db}=await legacyDatabase(t,{engine,migrated:true});
  const tokens={};
  for(const email of [owner,'second.owner@example.invalid',learner,trainer,leader,admin])tokens[email]=await signIn(db,email);
  const give=async(email,role,scope)=>{
    const r=await call(db,'grants',{token:tokens[owner],body:{action:'grant',email,role,scope,reason:'Synthetic staffing',commandId:commandId()}});
    assert.equal(r.status,200,JSON.stringify(r.body));
    return r.body.grant.id;
  };
  const grantIds={trainer:await give(trainer,'trainer',{kind:'station',key:'dishes'}),
    leader:await give(leader,'shift_leader',{kind:'area',key:'kitchen'}),admin:await give(admin,'admin')};
  return {db,tokens,grantIds};
}

test('state returns capabilities and a home screen for each role, and staff names only to staff',async t=>{
  const {db,tokens}=await staffed(t);
  const state=async email=>(await call(db,'state',{token:tokens[email]})).body.user;
  assert.deepEqual(await state(learner),{email:learner,manager:false,capabilities:['course.take'],home:'learner'});
  assert.deepEqual(await state(trainer),{email:trainer,manager:false,capabilities:['course.take','training.observe'],home:'trainer'});
  assert.deepEqual(await state(leader),{email:leader,manager:false,capabilities:['course.take','training.lead'],home:'leader'});
  assert.deepEqual(await state(admin),{email:admin,manager:false,capabilities:['course.take','grants.staff'],home:'admin'});
  const top=await state(owner);
  assert.equal(top.home,'owner');
  assert.equal(top.manager,true);
  assert(['roster.read','roster.write','grants.admin','identity.update'].every(c=>top.capabilities.includes(c)));
  assert.deepEqual((await call(db,'state')).body,{user:null});
  // The course screen offers the records link only to an owner.
  for(const email of [learner,trainer,leader,admin])assert.equal((await call(db,'course',{token:tokens[email]})).body.owner,false);
  assert.equal((await call(db,'course',{token:tokens[owner]})).body.owner,true);
});

test('guest, learner, trainer, leader and admin are denied every manager op by direct call, with no data and no writes (A06)',async t=>{
  const {db,tokens}=await staffed(t);
  const before=await snapshot(db);
  const grantCount=async()=>(await db.query('SELECT (SELECT count(*) FROM orientation.grants)::int AS g,(SELECT count(*) FROM orientation.logins)::int AS l')).rows[0];
  const countsBefore=await grantCount();
  for(const [op,body] of managerRequests){
    const label=`${op} ${body?.action||''}`;
    denied(await call(db,op,{body}),401,'guest '+label);
    for(const email of [learner,trainer,leader,admin])denied(await call(db,op,{body,token:tokens[email]}),403,email+' '+label);
  }
  for(const [op,body] of grantRequests){
    denied(await call(db,op,{body}),401,'guest grants '+body.action);
    for(const email of [learner,trainer,leader])denied(await call(db,op,{body,token:tokens[email]}),403,email+' grants '+body.action);
  }
  // Admin manages staff grants but is never handed admin, and never the roster.
  denied(await call(db,'grants',{token:tokens[admin],body:grantRequests[2][1]}),403,'admin grants admin');
  assert.deepEqual(await snapshot(db),before);
  assert.deepEqual(await grantCount(),countsBefore);
});

test('the paths the records screen uses, resolved through vercel.json, are denied the same way (A06 UI route)',async t=>{
  const {db,tokens}=await staffed(t);
  // The records page itself is the static app shell, with no data in it.
  assert.equal(route('/orientation/records'),'/orientation-ui/index.html');
  const shell=await readFile(new URL('../ui/index.html',import.meta.url),'utf8');
  assert.doesNotMatch(shell,/@|roster|manager/i);
  // Every service call the records screen makes is covered below.
  const screen=await readFile(new URL('../ui/records.tsx',import.meta.url),'utf8');
  const used=new Set([...screen.matchAll(/call\('(\w+)'(?:,\{action:'(\w+)')?/g)].map(([,op,action])=>op+(action?':'+action:'')));
  const covered=new Set(managerRequests.map(([op,body])=>op+(op==='people'&&body?.action?':'+body.action:'')));
  for(const call of used)assert(covered.has(call),'records screen calls '+call+' with no denial check');
  for(const [op,body] of managerRequests){
    const target=new URL(route('/orientation/service/'+op),'https://staging.example.invalid');
    assert.equal(target.pathname,'/api/orientation');
    const resolved=target.searchParams.get('op');
    assert.equal(resolved,op);
    denied(await call(db,resolved,{body}),401,'guest via UI '+op);
    for(const email of [learner,trainer,leader,admin])denied(await call(db,resolved,{body,token:tokens[email]}),403,email+' via UI '+op);
  }
  // And the app shell is told none of them are managers, so it shows no records screen.
  for(const email of [learner,trainer,leader,admin])assert.equal((await call(db,'state',{token:tokens[email]})).body.user.manager,false);
});

test('revoking access takes effect on the next request',async t=>{
  const {db,tokens,grantIds}=await staffed(t);
  const revoke=(grantId,token=tokens[owner])=>call(db,'grants',{token,body:{action:'revoke',grantId,reason:'Synthetic revocation',commandId:commandId()}});
  assert.equal((await call(db,'state',{token:tokens[trainer]})).body.user.home,'trainer');
  assert.equal((await revoke(grantIds.trainer)).status,200);
  assert.deepEqual((await call(db,'state',{token:tokens[trainer]})).body.user.capabilities,['course.take']);
  assert.equal((await call(db,'state',{token:tokens[trainer]})).body.user.home,'learner');
  // A second revocation is refused and writes nothing.
  assert.equal((await revoke(grantIds.trainer)).status,409);

  // The admin's very next request after revocation is refused.
  const list={action:'list'};
  assert.equal((await call(db,'grants',{token:tokens[admin],body:list})).status,200);
  assert.equal((await revoke(grantIds.admin)).status,200);
  denied(await call(db,'grants',{token:tokens[admin],body:list}),403,'revoked admin');
  // The revocation is a new row. The original grant is kept as written.
  const rows=(await db.query('SELECT g.role,r.reason FROM orientation.grants g JOIN orientation.grant_revocations r ON r.grant_id=g.id ORDER BY g.role')).rows;
  assert.deepEqual(rows,[{role:'admin',reason:'Synthetic revocation'},{role:'trainer',reason:'Synthetic revocation'}]);
});

test('a revoked owner grant stops manager ops even though the manager flag is unchanged, in the handler and inside the transaction',async t=>{
  const {db,tokens}=await staffed(t);
  const second='second.owner@example.invalid';
  assert.equal((await call(db,'roster',{token:tokens[second]})).status,200);
  await db.query(`INSERT INTO orientation.grant_revocations(grant_id,revoked_by,reason)
    SELECT g.id,(SELECT person_id FROM orientation.logins WHERE email=$1 AND valid_until IS NULL),'Synthetic'
    FROM orientation.grants g JOIN orientation.logins l USING (person_id) WHERE l.email=$2 AND g.role='owner'`,[owner,second]);
  for(const [op,body] of managerRequests)denied(await call(db,op,{body,token:tokens[second]}),403,'revoked owner '+op);
  assert.equal((await call(db,'state',{token:tokens[second]})).body.user.manager,false);
  // Called past the handler, as if access changed mid-request: the write transaction refuses too.
  const actor={email:second,manager:true};
  await assert.rejects(people(db,actor,{action:'preview',csv},config),{status:403});
  await assert.rejects(grants(db,actor,{action:'grant',email:learner,role:'trainer',reason:'Synthetic',commandId:commandId()}),{status:403});
});

test('nobody grants themselves access, and only the owner grants or revokes admin',async t=>{
  const {db,tokens,grantIds}=await staffed(t);
  const grant=(token,body)=>call(db,'grants',{token,body:{reason:'Synthetic',commandId:commandId(),...body}});
  denied(await grant(tokens[owner],{action:'grant',email:owner,role:'trainer'}),403,'owner self-grant');
  denied(await grant(tokens[admin],{action:'grant',email:admin,role:'shift_leader'}),403,'admin self-grant');
  denied(await grant(tokens[admin],{action:'grant',email:learner,role:'admin'}),403,'admin grants admin');
  denied(await call(db,'grants',{token:tokens[admin],body:{action:'revoke',grantId:grantIds.admin,reason:'Synthetic',commandId:commandId()}}),403,'admin revokes admin');
  // An admin can hand out and take back trainer and shift leader access.
  const given=await grant(tokens[admin],{action:'grant',email:learner,role:'trainer',scope:{kind:'station',key:'dishes'}});
  assert.equal(given.status,200);
  assert.equal((await call(db,'grants',{token:tokens[admin],body:{action:'revoke',grantId:given.body.grant.id,reason:'Synthetic',commandId:commandId()}})).status,200);
  // Admin is always restaurant-wide; owner is never granted here.
  assert.equal((await grant(tokens[owner],{action:'grant',email:learner,role:'admin',scope:{kind:'station',key:'dishes'}})).status,400);
  assert.equal((await grant(tokens[owner],{action:'grant',email:learner,role:'owner'})).status,400);
  assert.equal((await grant(tokens[owner],{action:'grant',email:learner,role:'admin'})).status,200);
  assert.equal((await call(db,'state',{token:tokens[learner]})).body.user.home,'admin');
  // The database refuses a self-grant even if the server check were bypassed.
  await assert.rejects(db.query(`INSERT INTO orientation.grants(person_id,role,scope_kind,granted_by,reason)
    SELECT person_id,'trainer','restaurant',person_id,'Synthetic' FROM orientation.logins WHERE email=$1`,[owner]),{code:'23514'});
});

test('a replayed grant returns the stored result and writes one grant',async t=>{
  const {db,tokens}=await staffed(t);
  const id=commandId();
  const body={action:'grant',email:learner,role:'shift_leader',scope:{kind:'area',key:'front'},reason:'Synthetic',commandId:id};
  const first=await call(db,'grants',{token:tokens[owner],body});
  const again=await call(db,'grants',{token:tokens[owner],body:{...body,scope:{key:'front',kind:'area'}}});
  assert.equal(first.status,200);
  assert.deepEqual(again,first);
  const count=(await db.query("SELECT count(*)::int AS n FROM orientation.grants WHERE role='shift_leader' AND scope_key='front'")).rows[0].n;
  assert.equal(count,1);
  // The same command id cannot be reused for a different request.
  denied(await call(db,'grants',{token:tokens[owner],body:{...body,role:'trainer'}}),409,'reused command id');
});

test('on Postgres 16 a revocation waits for the holder\'s in-flight write, then the next write is refused',{skip:postgresSkip},async t=>{
  const {db,grantIds}=await staffed(t,'postgres');
  // Released here, not in t.after: the pool's own cleanup waits for every client.
  const holder=await db.connect();
  let revoking;
  try{
    await holder.query('BEGIN');
    await recheckCapability(holder,admin,'grants.staff');
    let settled=false;
    revoking=grants(db,{email:owner},{action:'revoke',grantId:grantIds.admin,reason:'Synthetic',commandId:commandId()})
      .finally(()=>{settled=true});
    await new Promise(resolve=>setTimeout(resolve,300));
    assert.equal(settled,false,'the revocation must wait for the admin\'s open write');
    await holder.query('COMMIT');
  }finally{holder.release()}
  assert.equal((await revoking).revoked.id,grantIds.admin);
  await assert.rejects(transaction(db,client=>recheckCapability(client,admin,'grants.staff')),{status:403});
});
