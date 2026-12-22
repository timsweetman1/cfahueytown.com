import {test} from 'node:test';
import assert from 'node:assert/strict';
import {identity} from '../server/identity.js';
import {digest} from '../server/values.js';
import {call,commandId,courseVersion,legacyDatabase,signIn} from './support/fixtures.mjs';
import {postgresSkip} from './support/postgres.mjs';

const owner='owner@example.invalid';
const maya='maya@example.invalid',mayaNew='maya.new@example.invalid';
const jo='jo@example.invalid',joNew='jo.new@example.invalid';
const alex='alex@example.invalid',alexNew='alex.new@example.invalid';

async function setup(t,engine){
  const {db,jo2}=await legacyDatabase(t,{engine,migrated:true});
  const ownerToken=await signIn(db,owner);
  const change=(email,newEmail,id=commandId())=>call(db,'identity',{token:ownerToken,
    body:{action:'changeLogin',email,newEmail,reason:'Approved identity update (synthetic)',commandId:id}});
  const person=async email=>(await db.query('SELECT person_id FROM orientation.logins WHERE email=$1 ORDER BY id DESC LIMIT 1',[email])).rows[0]?.person_id;
  const roster=async()=>(await call(db,'roster',{token:ownerToken})).body.rows;
  const history=email=>call(db,'people',{token:ownerToken,body:{action:'history',email}});
  return {db,jo2,ownerToken,change,person,roster,history};
}
// What stays with a person when their sign-in address changes.
const kept=({email,email_sent,email_requested,invite_expires,...row})=>row;
const courseRecords=async db=>(await db.query(`SELECT
  (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.email,a.version,a.request_id) FROM orientation.activity a)::text AS activity,
  (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM orientation.completion_alerts c)::text AS alerts,
  (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.activity_key) FROM orientation.recertifications r)::text AS cycles`)).rows[0];

test('changing someone\'s login keeps their person, progress, receipts, cycles and access (B09)',async t=>{
  const {db,jo2,change,person,roster,history}=await setup(t);
  const tokens={maya:await signIn(db,maya),jo:await signIn(db,jo),alex:await signIn(db,alex)};
  const ownerToken=await signIn(db,owner);
  assert.equal((await call(db,'grants',{token:ownerToken,body:{action:'grant',email:alex,role:'trainer',
    scope:{kind:'station',key:'dishes'},reason:'Synthetic',commandId:commandId()}})).status,200);
  const before={people:{maya:await person(maya),jo:await person(jo),alex:await person(alex)},
    roster:Object.fromEntries((await roster()).map(r=>[r.email,r])),
    mayaHistory:(await history(maya)).body,joHistory:(await history(jo)).body,
    mayaCourse:(await call(db,'course',{token:tokens.maya})).body,joCourse:(await call(db,'course',{token:tokens.jo})).body,
    records:await courseRecords(db)};
  assert.equal(before.mayaCourse.initial,61);
  assert(before.mayaCourse.signoff.receipt);

  for(const [from,to] of [[maya,mayaNew],[jo,joNew],[alex,alexNew]]){
    const r=await change(from,to);
    assert.equal(r.status,200,JSON.stringify(r.body));
    assert.deepEqual(r.body,{email:to,previous:from});
  }
  // Nothing filed under the old addresses moved or changed.
  assert.deepEqual(await courseRecords(db),before.records);
  // Same person, now signing in with the new address.
  assert.equal(await person(mayaNew),before.people.maya);
  assert.equal(await person(joNew),before.people.jo);
  assert.equal(await person(alexNew),before.people.alex);

  // The old address no longer signs in: its sessions ended and its account is inactive.
  assert.deepEqual((await call(db,'state',{token:tokens.maya})).body,{user:null});
  assert.equal((await call(db,'login',{body:{email:maya,password:'synthetic password'}})).status,401);

  const fresh={maya:await signIn(db,mayaNew),jo:await signIn(db,joNew),alex:await signIn(db,alexNew)};
  const mayaCourse=(await call(db,'course',{token:fresh.maya})).body;
  assert.deepEqual({...mayaCourse,signoff:mayaCourse.signoff},{...before.mayaCourse});
  assert.equal(mayaCourse.signoff.receipt,before.mayaCourse.signoff.receipt,'the dated receipt is the same receipt');
  const joCourse=(await call(db,'course',{token:fresh.jo})).body;
  assert.deepEqual(joCourse,before.joCourse);
  assert.deepEqual([joCourse.cycle,joCourse.cycleKey,joCourse.initial],[2,jo2,12]);

  // Jo carries on from step 12 of round 2 under the new address.
  const step={step:12,id:commandId(),cycleKey:jo2};
  assert.deepEqual((await call(db,'progress',{token:fresh.jo,body:step})).body,{next:13,passed:true,explanation:'',signoff:null});
  assert.equal((await call(db,'course',{token:fresh.jo})).body.initial,13);
  // Stepping back to a finished step is still a no-op, across both addresses.
  assert.equal((await call(db,'progress',{token:fresh.jo,body:{step:3,id:commandId(),cycleKey:jo2}})).body.next,13);

  // The roster lists each person once, under the new address, with their records.
  const after=Object.fromEntries((await roster()).map(r=>[r.email,r]));
  for(const [from,to] of [[maya,mayaNew],[alex,alexNew]]){
    assert(!(from in after),from+' is no longer listed');
    assert.deepEqual(kept(after[to]),kept(before.roster[from]));
  }
  assert.equal(after[joNew].progress,13);
  assert.deepEqual((await history(mayaNew)).body,before.mayaHistory);
  assert.equal((await history(joNew)).body.cycles.length,2);
  assert.deepEqual((await history(joNew)).body.cycles[1],before.joHistory.cycles[1]);

  // Access is granted to the person, so it follows the login change.
  assert.equal((await call(db,'state',{token:fresh.alex})).body.user.home,'trainer');
  const listed=(await call(db,'grants',{token:ownerToken,body:{action:'list'}})).body.grants.find(g=>g.role==='trainer');
  assert.equal(listed.email,alexNew);

  // Recertifying under the new address sees round 1 completed under the old one.
  const recert=await call(db,'people',{token:ownerToken,body:{action:'recertify',people:[{email:mayaNew,cycleKey:courseVersion}]}});
  assert.deepEqual(recert.body,{assigned:1});
  const round2=(await call(db,'course',{token:fresh.maya})).body;
  assert.deepEqual([round2.cycle,round2.initial,round2.signoff],[2,0,null]);
});

test('a released address is never given to anyone again, so it inherits nothing (B09)',async t=>{
  const {db,ownerToken,change,person,roster,history}=await setup(t);
  assert.equal((await change(maya,mayaNew)).status,200);
  const records=await courseRecords(db);

  for(const action of ['invite','resend','reset']){
    const r=await call(db,'manage',{token:ownerToken,body:{action,email:maya,delivery:'email'}});
    assert.equal(r.status,409,action);
    assert.doesNotMatch(r.body.error,/@/);
  }
  const preview=await call(db,'people',{token:ownerToken,body:{action:'preview',csv:'email,name\n'+maya+',Someone Else'}});
  assert.equal(preview.body.rows[0].status,'inactive');
  // No login change may land on a released address, or on one with any course record.
  assert.equal((await change(jo,maya)).status,409);
  assert.equal((await change(jo,'history.only@example.invalid')).status,409);
  assert.equal((await change(jo,mayaNew)).status,409);
  // The database refuses it too, even if the server checks were bypassed.
  await assert.rejects(db.query('UPDATE orientation.accounts SET active=true WHERE email=$1',[maya]),{code:'42501'});

  // The released address has no learner of its own any more.
  assert.equal((await history(maya)).status,404);
  assert(!(await roster()).some(r=>r.email===maya));
  assert.deepEqual(await courseRecords(db),records);

  // A brand-new address is a new person with an empty record.
  const invited=await call(db,'manage',{token:ownerToken,body:{action:'invite',email:'maya.second@example.invalid',delivery:'email'}});
  assert.deepEqual(invited.body,{email:'maya.second@example.invalid',status:'queued'});
  assert.notEqual(await person('maya.second@example.invalid'),await person(mayaNew));
  const row=(await roster()).find(r=>r.email==='maya.second@example.invalid');
  assert.deepEqual([row.progress,row.completed_at,row.name,row.cycle],[0,null,'',1]);
});

test('login changes refuse managers, staff without owner access and bad input, and a replay changes nothing twice',async t=>{
  const {db,change,person}=await setup(t);
  assert.equal((await change('second.owner@example.invalid','second.new@example.invalid')).status,403);
  assert.equal((await change('missing@example.invalid','missing.new@example.invalid')).status,404);
  assert.equal((await change('removed@example.invalid','removed.new@example.invalid')).status,404);
  assert.equal((await change(maya,maya)).status,400);
  assert.equal((await change(maya,'not-an-address')).status,400);
  assert.equal((await call(db,'identity',{token:await signIn(db,owner),
    body:{action:'changeLogin',email:maya,newEmail:mayaNew,reason:'',commandId:commandId()}})).status,400);

  const id=commandId();
  const first=await change(maya,mayaNew,id);
  assert.equal(first.status,200);
  assert.deepEqual(await change(maya,mayaNew,id),first);
  const logins=(await db.query('SELECT count(*)::int AS n FROM orientation.logins WHERE person_id=$1',[await person(mayaNew)])).rows[0].n;
  assert.equal(logins,2);
  // The change is recorded with who approved it and why.
  const closed=(await db.query(`SELECT l.close_reason,o.email AS by FROM orientation.logins l
    JOIN orientation.logins o ON o.person_id=l.closed_by AND o.valid_until IS NULL WHERE l.email=$1`,[maya])).rows[0];
  assert.deepEqual(closed,{close_reason:'Approved identity update (synthetic)',by:owner});
  // Reserved manager addresses from the release manifest are never a source or target.
  const reserved={managers:[{addressHash:digest('reserved@example.invalid')}]};
  await assert.rejects(identity(db,{email:owner},{action:'changeLogin',email:jo,newEmail:'reserved@example.invalid',
    reason:'Synthetic',commandId:commandId()},reserved),{status:403});
});

test('two owners changing the same login at once on Postgres 16 produce one change',{skip:postgresSkip},async t=>{
  const {db,change,person}=await setup(t,'postgres');
  const results=await Promise.all([change(maya,'maya.a@example.invalid'),change(maya,'maya.b@example.invalid')]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,404]);
  const id=await person(maya);
  const open=(await db.query('SELECT email FROM orientation.logins WHERE person_id=$1 AND valid_until IS NULL',[id])).rows;
  assert.equal(open.length,1);
  assert.equal(open[0].email,results.find(r=>r.status===200).body.email);
});
