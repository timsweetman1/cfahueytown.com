import {test} from 'node:test';
import assert from 'node:assert/strict';
import {canReviewSignups,reviewSignup,signupRequests} from '../server/signup.js';
import {digest} from '../server/values.js';
import {call,legacyDatabase,signIn} from './support/fixtures.mjs';

const example={name:'New Learner',email:'new.learner@example.invalid'};
const actor={email:'owner@example.invalid',manager:true};
const reviewers=new Set([digest(actor.email)]);
const config={managers:[]};

for(const migrated of [false,true]){
  test(`signups require review before one learner invitation and support retries (migrated: ${migrated})`,async t=>{
    const {db}=await legacyDatabase(t,{migrated});
    async function signup(body=example){
      const response=await call(db,'requestAccess',{body});
      assert.equal(response.status,200);
      assert.deepEqual(response.body,{ok:true});
    }
    const pending=()=>signupRequests(db,actor,{reviewers});
    const decision=(id,action)=>reviewSignup(db,actor,{id,decision:action},config,reviewers);
    await signup();
    await signup({...example,email:' NEW.LEARNER@example.INVALID ',name:'Another Name'});
    // Neither password setup nor an account exists while approval is pending.
    assert.equal((await db.query('SELECT 1 FROM orientation.accounts WHERE email=$1',[example.email])).rowCount,0);
    assert.equal((await db.query('SELECT 1 FROM orientation.invitation_emails WHERE email=$1',[example.email])).rowCount,0);
    const {requests}=await pending();
    assert.equal(requests.length,1);
    assert.deepEqual(await signupRequests(db,actor,{summary:true,reviewers}),{count:1});
    const [{id,name,email,requestedAt}]=requests;
    assert.equal(name,example.name);
    assert.equal(email,example.email);
    assert.ok(requestedAt);
    const approved=await decision(id,'approve');
    assert.equal(approved.status,'approved');
    assert.equal(approved.invitation.email,example.email);
    const account=await db.query('SELECT email,display_name,manager,active,password_hash FROM orientation.accounts WHERE email=$1',[example.email]);
    assert.deepEqual(account.rows,[{email:example.email,display_name:example.name,manager:false,active:true,password_hash:null}]);
    assert.deepEqual(await decision(id,'approve'),{ok:true,status:'approved'});
    await assert.rejects(decision(id,'decline'),{status:409});
    await signup();
    assert.equal((await pending()).requests.length,0);
    assert.deepEqual(await signupRequests(db,actor,{summary:true,reviewers}),{count:0});
    const {rows:[mail]}=await db.query('SELECT id FROM orientation.invitation_emails WHERE email=$1',[email]);
    assert.equal(mail.id,approved.invitation.id);

    const second='another.learner@example.invalid';
    await signup({...example,email:second});
    const [{id:secondId}]=(await pending()).requests;
    assert.equal((await decision(secondId,'decline')).status,'declined');
    await signup({...example,email:second});
    assert.equal((await pending()).requests.length,0);
    assert.equal((await db.query('SELECT 1 FROM orientation.accounts WHERE email=$1',[second])).rowCount,0);

    // A manager may independently enroll someone between request and review.
    const third='third.learner@example.invalid';
    await signup({...example,email:third});
    const [{id:thirdId}]=(await pending()).requests;
    await db.query("INSERT INTO orientation.accounts(email,password_hash) VALUES ($1,'original')",[third]);
    assert.equal((await decision(thirdId,'approve')).status,'existing');
    const {rows:[untouched]}=await db.query('SELECT password_hash FROM orientation.accounts WHERE email=$1',[third]);
    assert.equal(untouched.password_hash,'original');
    assert.equal((await db.query('SELECT 1 FROM orientation.invitation_emails WHERE email=$1',[third])).rowCount,0);
    for(const email of ['removed@example.invalid','history.only@example.invalid',actor.email])await signup({...example,email});
    assert.equal((await pending()).requests.length,0);
  });
}

test('public signup validation, rate limits and restricted review endpoints',async t=>{
  const {db}=await legacyDatabase(t);
  assert.equal((await call(db,'requestAccess',{body:{...example,email:'two@example.invalid,three@example.invalid'}})).status,400);
  assert.equal((await call(db,'requestAccess',{body:{...example,name:'\u0001Unsafe'}})).status,400);
  assert.equal((await call(db,'requestAccess',{body:example,headers:{origin:'https://other.example.invalid'}})).status,403);
  assert.equal((await call(db,'signupRequests')).status,401);
  const token=await signIn(db,actor.email);
  assert.equal((await call(db,'signupRequests',{token})).status,403);
  assert.equal((await call(db,'reviewSignup',{token,body:{}})).status,403);
  const state=(await call(db,'state',{token})).body.user;
  assert.equal(state.manager,true);
  assert.equal(state.canReviewSignups,undefined);
  const access={capabilities:new Set(['roster.write'])};
  assert.equal(canReviewSignups(actor,access,reviewers),true);
  assert.equal(canReviewSignups({...actor,manager:false},access,reviewers),false);
  assert.equal(canReviewSignups(actor,{capabilities:new Set()},reviewers),false);
  const ip='198.51.100.2';
  for(let n=0;n<35;n++){
    const submit=await call(db,'requestAccess',{body:example,headers:{'x-vercel-forwarded-for':ip}});
    assert.equal(submit.status,200);
  }
  assert.equal((await call(db,'requestAccess',{body:example,headers:{'x-vercel-forwarded-for':ip}})).status,429);
  assert.equal((await db.query('SELECT 1 FROM orientation.signup_requests')).rowCount,1);
});
