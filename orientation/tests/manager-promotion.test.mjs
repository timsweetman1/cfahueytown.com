import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {activate,login,secret,sessionAccess} from '../server/accounts.js';
import {invitationMail} from '../server/alerts.js';
import {config as release} from '../server/course.js';
import {requestPasswordReset} from '../server/password-recovery.js';
import {canReviewSignups,signupRequests} from '../server/signup.js';
import {digest} from '../server/values.js';
import {call,legacyDatabase,signIn} from './support/fixtures.mjs';

const password='synthetic account password';
const designation=email=>({
  managers:[{addressHash:digest(email),promotionId:randomUUID()}],
  expires:new Date(Date.now()+86400000).toISOString()
});
const noManagers={managers:[]};

async function establishLogin(db,email){
  const token=secret();
  await db.query("UPDATE orientation.accounts SET invite_hash=$2,invite_expires=now()+interval '1 day' WHERE email=$1",[email,digest(token)]);
  return activate(db,{email,token,password},noManagers);
}

async function ownerGrants(db,email){
  return (await db.query(`SELECT g.id FROM orientation.grants g JOIN orientation.logins l USING(person_id)
    WHERE l.email=$1 AND l.valid_until IS NULL AND g.role='owner'`,[email])).rows;
}

test('an existing learner invite opens manager records only after successful activation',async t=>{
  const {db}=await legacyDatabase(t,{migrated:true});
  const email='invited@example.invalid',config=designation(email);
  const {rows:[job]}=await db.query('SELECT id FROM orientation.invitation_emails WHERE email=$1',[email]);
  const workerKey=randomUUID()+randomUUID();
  const {invitation}=await invitationMail(db,{action:'prepareInvitation',id:job.id},workerKey);
  await invitationMail(db,{action:'invitationSent',id:job.id},workerKey);
  const previousSession=await signIn(db,email);
  const otherSession=await signIn(db,'maya@example.invalid');

  await assert.rejects(activate(db,{email,token:secret(),password},config),{status:400});
  assert.deepEqual(await ownerGrants(db,email),[]);
  assert.equal((await sessionAccess(db,previousSession)).user.manager,false);

  const session=await activate(db,{email,token:invitation.token,password},config);
  const {user,access}=await sessionAccess(db,session);
  assert.equal(user.manager,true);
  assert.equal(access.home,'owner');
  assert.equal((await call(db,'roster',{token:session})).status,200);
  const reviewers=new Set([digest(email)]);
  assert.equal(canReviewSignups(user,access,reviewers),true);
  assert.deepEqual(await signupRequests(db,user,{reviewers}),{requests:[]});
  assert.equal((await ownerGrants(db,email)).length,1);
  assert.deepEqual(await sessionAccess(db,previousSession),{});
  assert.equal((await sessionAccess(db,otherSession)).user.manager,false);
  await assert.rejects(activate(db,{email,token:invitation.token,password},config),{status:400});
});

test('verified login elevates an established account once and respects later revocation',async t=>{
  const {db}=await legacyDatabase(t,{migrated:true});
  const email='maya@example.invalid',config=designation(email);
  const prior=await establishLogin(db,email);
  const earlier=await signIn(db,email);
  await assert.rejects(login(db,{email,password:'incorrect synthetic password'},config),{status:401});
  assert.deepEqual(await ownerGrants(db,email),[]);
  assert.equal((await sessionAccess(db,prior)).user.manager,false);

  // Exercise the HTTP login route with the same configuration shape as a release.
  const saved={managers:release.managers,expires:release.expires};
  Object.assign(release,config);
  t.after(()=>Object.assign(release,saved));
  const response=await call(db,'login',{body:{email,password}});
  assert.equal(response.status,200);
  const promoted=response.headers['set-cookie'].split(';')[0].split('=')[1];
  assert.equal((await call(db,'roster',{token:promoted})).status,200);
  for(const old of [prior,earlier])assert.deepEqual(await sessionAccess(db,old),{});
  const repeated=await login(db,{email,password},config);
  assert.equal((await sessionAccess(db,promoted)).user.manager,true);
  assert.equal((await sessionAccess(db,repeated)).user.manager,true);
  const grants=await ownerGrants(db,email);
  assert.equal(grants.length,1);

  await db.query(`INSERT INTO orientation.grant_revocations(grant_id,revoked_by,reason)
    SELECT $1,person_id,'Synthetic owner revocation' FROM orientation.logins
    WHERE email='owner@example.invalid' AND valid_until IS NULL`,[grants[0].id]);
  const after=await login(db,{email,password},config);
  assert.equal((await call(db,'roster',{token:after})).status,403);
  await db.query('UPDATE orientation.accounts SET manager=false WHERE email=$1',[email]);
  const demoted=await login(db,{email,password},config);
  assert.equal((await sessionAccess(db,demoted)).user.manager,false);
  assert.equal((await call(db,'roster',{token:demoted})).status,403);
  assert.deepEqual(await ownerGrants(db,email),grants);
});

test('unselected learners and inactive accounts do not gain manager access',async t=>{
  const {db}=await legacyDatabase(t,{migrated:true});
  const email='alex@example.invalid';
  const existing=await establishLogin(db,email);
  const config=designation('removed@example.invalid');
  config.managers.push({addressHash:digest(email)});
  const next=await login(db,{email,password},config);
  assert.equal((await sessionAccess(db,next)).user.manager,false);
  assert.equal((await sessionAccess(db,existing)).user.manager,false);
  assert.deepEqual(await ownerGrants(db,email),[]);
  await assert.rejects(login(db,{email:'removed@example.invalid',password},config),{status:401});
  assert.deepEqual(await ownerGrants(db,'removed@example.invalid'),[]);
});

test('a closed login mapping cannot claim an outstanding manager designation',async t=>{
  const {db}=await legacyDatabase(t,{migrated:true});
  const email='alex@example.invalid',config=designation(email);
  await establishLogin(db,email);
  await db.query(`UPDATE orientation.logins SET valid_until=now(),close_reason='Retired address'
    WHERE email=$1 AND valid_until IS NULL`,[email]);
  await assert.rejects(login(db,{email,password},config));
  const {rows:[account]}=await db.query('SELECT manager FROM orientation.accounts WHERE email=$1',[email]);
  assert.equal(account.manager,false);
  assert.deepEqual((await db.query('SELECT email FROM orientation.manager_promotions WHERE email=$1',[email])).rows,[]);
});

test('a legacy account can claim its designation once before the role schema exists',async t=>{
  const {db}=await legacyDatabase(t);
  const email='alex@example.invalid',config=designation(email);
  const previous=await establishLogin(db,email);
  const manager=await login(db,{email,password},config);
  assert.equal((await call(db,'roster',{token:manager})).status,200);
  assert.deepEqual(await sessionAccess(db,previous),{});
  const {rows}=await db.query('SELECT email,person_id FROM orientation.manager_promotions');
  assert.deepEqual(rows,[{email,person_id:null}]);
  await db.query('UPDATE orientation.accounts SET manager=false WHERE email=$1',[email]);
  const demoted=await login(db,{email,password},config);
  assert.equal((await call(db,'roster',{token:demoted})).status,403);
});

test('a promotion for an existing person cannot bootstrap a missing account',async t=>{
  const {db}=await legacyDatabase(t,{migrated:true});
  const email='unregistered@example.invalid',config=designation(email);
  assert.equal(await requestPasswordReset(db,{email},config),null);
  assert.deepEqual((await db.query('SELECT email FROM orientation.accounts WHERE email=$1',[email])).rows,[]);
  assert.deepEqual((await db.query('SELECT id FROM orientation.password_resets WHERE email=$1',[email])).rows,[]);
});
