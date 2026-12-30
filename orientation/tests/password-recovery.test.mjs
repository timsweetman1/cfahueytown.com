import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {activate,secret} from '../server/accounts.js';
import {invitationMail} from '../server/alerts.js';
import {requestPasswordReset} from '../server/password-recovery.js';
import {digest} from '../server/values.js';
import {call,legacyDatabase,signIn} from './support/fixtures.mjs';

const noManagers={managers:[]};
const oldPassword='existing synthetic password';
const newPassword='replacement synthetic password';

async function requestThroughSite(db,email){
  const response=await call(db,'requestPasswordReset',{body:{email}});
  assert.equal(response.status,200);
  assert.deepEqual(response.body,{ok:true});
  assert.equal(response.headers['set-cookie'],undefined);
}

async function receiveLink(db,email,id,worker=randomUUID()+randomUUID()){
  const jobs=await invitationMail(db,{action:'listInvitations'},worker);
  assert.ok(jobs.ids.includes(id));
  const {invitation}=await invitationMail(db,{action:'prepareInvitation',id},worker);
  assert.equal(invitation.email,email);
  assert.ok(new Date(invitation.expires)>Date.now());
  await invitationMail(db,{action:'invitationSent',id},worker);
  return invitation.token;
}

async function installPassword(db,email){
  const token=secret();
  await db.query(`UPDATE orientation.accounts SET invite_hash=$2,invite_expires=now()+interval '1 day'
    WHERE email=$1`,[email,digest(token)]);
  return activate(db,{email,token,password:oldPassword},noManagers);
}

const state=async(db,token)=>(await call(db,'state',{token})).body.user;
const resetRows=async(db,email)=>(await db.query('SELECT id FROM orientation.password_resets WHERE email=$1',[email])).rows;

// Advance the stored request by eleven minutes without sleeping through the
// resend cooldown. Keep both deliveries on the same synthetic mail worker.
async function requestResend(t){
  const {db}=await legacyDatabase(t,{migrated:true});
  const email='maya@example.invalid',worker=randomUUID()+randomUUID();
  await requestThroughSite(db,email);
  const [first]=await resetRows(db,email);
  const original=await receiveLink(db,email,first.id,worker);
  const {rows:[aged]}=await db.query(`UPDATE orientation.password_resets
    SET requested_at=requested_at-interval '11 minutes',sent_at=sent_at-interval '11 minutes',
      expires=expires-interval '11 minutes'
    WHERE id=$1 RETURNING expires`,[first.id]);
  await requestThroughSite(db,email);
  const {rows:[pending]}=await db.query('SELECT id,expires,sent_at FROM orientation.password_resets WHERE email=$1',[email]);
  assert.equal(pending.sent_at,null);
  assert.deepEqual(pending.expires,aged.expires,'resending must retain the original deadline');
  return {db,email,worker,original,pending};
}

test('the first reset email still works while a requested resend awaits delivery',async t=>{
  const {db,email,worker,original,pending}=await requestResend(t);
  const jobs=await invitationMail(db,{action:'listInvitations'},worker);
  assert.ok(jobs.ids.includes(pending.id));
  const complete=()=>call(db,'activate',{body:{email,token:original,password:newPassword}});
  assert.equal((await complete()).status,200);
  assert.deepEqual(await invitationMail(db,{action:'prepareInvitation',id:pending.id},worker),{invitation:null});
  assert.equal((await complete()).status,400);
});

test('a resend delivers the same reset link until expiry, then a new request delivers a fresh link',async t=>{
  const {db,email,worker,original,pending}=await requestResend(t);
  const resent=await receiveLink(db,email,pending.id,worker);
  assert.ok(resent===original,'the earlier and later emails must work interchangeably');
  await db.query("UPDATE orientation.password_resets SET expires=now()-interval '1 minute' WHERE id=$1",[pending.id]);
  await requestThroughSite(db,email);
  const [replacement]=await resetRows(db,email);
  assert.notEqual(replacement.id,pending.id);
  const fresh=await receiveLink(db,email,replacement.id,worker);
  assert.ok(fresh!==original,'an expired link must never become valid again');
  const complete=token=>call(db,'activate',{body:{email,token,password:newPassword}});
  assert.equal((await complete(original)).status,400);
  assert.equal((await complete(fresh)).status,200);
});

test('an undelivered reset can retry immediately while a delivered reset respects the cooldown',async t=>{
  const {db}=await legacyDatabase(t,{migrated:true});
  const email='owner@example.invalid',worker=randomUUID()+randomUUID();
  const request=()=>requestPasswordReset(db,{email},noManagers);
  const first=await request();
  const {invitation}=await invitationMail(db,{action:'prepareInvitation',id:first.id},worker);
  const retry=await request();
  assert.equal(retry.id,first.id);
  await db.query("UPDATE orientation.password_resets SET requested_at=now()-interval '11 minutes' WHERE id=$1",[first.id]);
  const delivered=await receiveLink(db,email,retry.id,worker);
  assert.ok(delivered===invitation.token);
  assert.equal(await request(),null);
  const {ids}=await invitationMail(db,{action:'listInvitations'},worker);
  assert.ok(!ids.includes(first.id));
});

for(const [role,email] of [['manager','owner@example.invalid'],['learner','maya@example.invalid']]){
  test(`a ${role} can reset their password by email without losing existing access before use`,async t=>{
    const {db}=await legacyDatabase(t,{migrated:true});
    const firstSession=await installPassword(db,email);
    const otherSession=await signIn(db,email);
    const before=await state(db,firstSession);
    assert.equal(before.manager,role==='manager');

    await requestThroughSite(db,email);
    const [job]=await resetRows(db,email);
    assert.ok(job);
    await requestThroughSite(db,email.toUpperCase());
    assert.deepEqual(await resetRows(db,email),[job]);
    const token=await receiveLink(db,email,job.id);
    assert.deepEqual(await state(db,firstSession),before);
    assert.deepEqual(await state(db,otherSession),before);
    const login=password=>call(db,'login',{body:{email,password}});
    assert.equal((await login(oldPassword)).status,200);

    const complete=()=>call(db,'activate',{body:{email,token,password:newPassword}});
    const response=await complete();
    assert.equal(response.status,200);
    assert.equal(await state(db,firstSession),null);
    assert.equal(await state(db,otherSession),null);
    const newSession=response.headers['set-cookie'].split(';')[0].split('=')[1];
    assert.deepEqual(await state(db,newSession),before);
    assert.equal((await login(oldPassword)).status,401);
    assert.equal((await login(newPassword)).status,200);
    assert.equal((await complete()).status,400);
    assert.deepEqual(await state(db,newSession),before);
  });
}

test('a designated first-time manager can set up from mail and review the roster',async t=>{
  const {db}=await legacyDatabase(t,{migrated:true});
  const email='new.manager@example.invalid';
  const config={managers:[{addressHash:digest(email),tokenHash:digest(secret())}],
    expires:new Date(Date.now()+86_400_000).toISOString()};
  const job=await requestPasswordReset(db,{email},config);
  assert.equal(job.email,email);
  const token=await receiveLink(db,email,job.id);
  const session=await activate(db,{email,token,password:newPassword},config);
  assert.equal((await state(db,session)).manager,true);
  assert.equal((await call(db,'roster',{token:session})).status,200);
  await assert.rejects(activate(db,{email,token,password:newPassword},config),{status:400});
});

test('unknown, staged and revoked addresses get the same response with no access changes',async t=>{
  const {db}=await legacyDatabase(t,{migrated:true});
  const pending='pending@example.invalid';
  assert.equal((await call(db,'requestAccess',{body:{name:'Awaiting Review',email:pending}})).status,200);
  const accounts=async()=>(await db.query('SELECT * FROM orientation.accounts ORDER BY email')).rows;
  const before=await accounts();
  for(const email of ['unknown@example.invalid','staged@example.invalid','removed@example.invalid',pending]){
    await requestThroughSite(db,email);
    assert.deepEqual(await resetRows(db,email),[]);
  }
  const removed='removed@example.invalid';
  const config={managers:[{addressHash:digest(removed),tokenHash:digest(secret())}],
    expires:new Date(Date.now()+86_400_000).toISOString()};
  assert.equal(await requestPasswordReset(db,{email:removed},config),null);
  assert.deepEqual(await resetRows(db,removed),[]);
  assert.deepEqual(await accounts(),before);
  await requestThroughSite(db,'invited@example.invalid');
  assert.equal((await resetRows(db,'invited@example.invalid')).length,1);
});

test('revocation or expiry before recovery leaves the account unavailable through that link',async t=>{
  const {db}=await legacyDatabase(t,{migrated:true});
  const owner=await signIn(db,'owner@example.invalid');
  for(const [email,reason] of [['alex@example.invalid','revoked'],['jo@example.invalid','expired']]){
    await requestThroughSite(db,email);
    const [job]=await resetRows(db,email);
    const token=await receiveLink(db,email,job.id);
    if(reason==='revoked'){
      assert.equal((await call(db,'manage',{token:owner,body:{action:'revoke',email}})).status,200);
    }else{
      await db.query(`UPDATE orientation.password_resets SET requested_at=now()-interval '2 hours',
        expires=now()-interval '1 second' WHERE id=$1`,[job.id]);
    }
    const account=async()=>(await db.query('SELECT active,password_hash,manager FROM orientation.accounts WHERE email=$1',[email])).rows[0];
    const before=await account();
    assert.equal((await call(db,'activate',{body:{email,token,password:newPassword}})).status,400);
    assert.deepEqual(await account(),before);
  }
});
