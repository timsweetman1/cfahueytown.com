import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {call,legacyDatabase} from './support/fixtures.mjs';
import {digest} from '../server/values.js';

test('only the mail worker sees pending notification IDs, and settlement is idempotent',async t=>{
  const {db}=await legacyDatabase(t);
  const worker=randomUUID()+randomUUID();
  const before=process.env.ORIENTATION_WORKER_FINGERPRINT;
  process.env.ORIENTATION_WORKER_FINGERPRINT=digest(worker);
  t.after(()=>{
    if(before===undefined)delete process.env.ORIENTATION_WORKER_FINGERPRINT;
    else process.env.ORIENTATION_WORKER_FINGERPRINT=before;
  });
  const mailbox=(action,id)=>call(db,'alerts',{body:{action,id},headers:{authorization:'Bearer '+worker}});
  const signup=await call(db,'requestAccess',{body:{name:'Sample Learner',email:'intake@example.invalid'}});
  assert.equal(signup.status,200);
  assert.equal((await call(db,'alerts',{body:{action:'listSignupAlerts'}})).status,403);
  const listed=await mailbox('listSignupAlerts');
  assert.equal(listed.status,200);
  const [id]=listed.body.ids;
  assert.ok(id);
  assert.deepEqual((await mailbox('prepareSignupAlert',id)).body,{alert:{id}});
  for(let attempt=0;attempt<2;attempt++)assert.deepEqual((await mailbox('signupAlertSent',id)).body,{ok:true});
  assert.deepEqual((await mailbox('listSignupAlerts')).body,{ids:[]});
  assert.deepEqual((await mailbox('prepareSignupAlert',id)).body,{alert:null});
  assert.equal((await mailbox('prepareSignupAlert','invalid')).status,400);
  const {rows:[row]}=await db.query('SELECT status,notified_at FROM orientation.signup_requests WHERE id=$1',[id]);
  assert.equal(row.status,'pending');
  assert.ok(row.notified_at);
});
