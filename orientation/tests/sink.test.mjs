import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {migrate} from '../server/migrate.js';
import {authorizeNotifier,workerFingerprint} from '../server/alerts.js';
import {recordSink,redactLink} from '../server/staging.js';
import {seed} from '../../staging/seed.mjs';
import {deliverPending,inviteLink} from '../../staging/mail-sink.mjs';
import {blockOutbound} from '../../staging/network-guard.mjs';
import {call,signIn} from './support/fixtures.mjs';
import {memoryDatabase,markDisposable} from './support/disposable.mjs';

const workerKey='0123456789abcdef'.repeat(4)+'89abcdef';
const fingerprint=createHash('sha256').update(workerKey).digest('hex');
const env={ORIENTATION_WORKER_FINGERPRINT:fingerprint};

async function staging(t){
  const db=await memoryDatabase();
  t.after(()=>db.close());
  await markDisposable(db,'staging');
  await migrate(db);
  await seed(db);
  const saved=process.env.ORIENTATION_WORKER_FINGERPRINT;
  process.env.ORIENTATION_WORKER_FINGERPRINT=fingerprint;
  t.after(()=>saved===undefined?delete process.env.ORIENTATION_WORKER_FINGERPRINT:process.env.ORIENTATION_WORKER_FINGERPRINT=saved);
  const guard=blockOutbound();
  t.after(()=>guard.restore());
  return {db,guard};
}
async function sinkRows(db){
  return (await db.query('SELECT template,job_id,audience,recipient_id,link_path FROM staging.mail_sink ORDER BY id')).rows;
}

test('an invite lands in the sink once, with its setup token redacted and the recipient named by person id',async t=>{
  const {db,guard}=await staging(t);
  const owner=await signIn(db,'owner@example.invalid');
  const invite=()=>call(db,'manage',{token:owner,body:{action:'invite',email:'new.hire@example.invalid',delivery:'email'}});
  // A double tap queues one job, as A01 requires.
  const [first,second]=[await invite(),await invite()];
  assert.equal(first.status,200);
  assert.equal(second.status,200);
  assert.equal(await deliverPending(db,{workerKey,env}),1);
  assert.equal(await deliverPending(db,{workerKey,env}),0);
  const rows=await sinkRows(db);
  assert.equal(rows.length,1);
  const [row]=rows;
  assert.equal(row.template,'learner-invite');
  assert.equal(row.audience,'learner');
  assert.equal(row.link_path,'/orientation/activate#invite=[redacted]');
  const person=(await db.query("SELECT person_id FROM orientation.logins WHERE email='new.hire@example.invalid' AND valid_until IS NULL")).rows[0];
  assert.equal(row.recipient_id,person.person_id);
  // The job id is the invitation id; the address itself is not in the sink.
  const job=(await db.query("SELECT id,sent_at FROM orientation.invitation_emails WHERE email='new.hire@example.invalid'")).rows[0];
  assert.equal(row.job_id,job.id);
  assert.notEqual(job.sent_at,null);
  assert(!JSON.stringify(rows).includes('new.hire@example.invalid'));
  // The token the worker minted works, and appears nowhere in the sink.
  const {rows:[account]}=await db.query("SELECT invite_hash FROM orientation.accounts WHERE email='new.hire@example.invalid'");
  assert.match(account.invite_hash,/^[a-f0-9]{64}$/);
  assert(!JSON.stringify(rows).includes(account.invite_hash));
  assert.deepEqual(guard.attempts,[]);
});

test('the redacted invite still activates: the sink hides the token, not the invitation',async t=>{
  const {db}=await staging(t);
  const owner=await signIn(db,'owner@example.invalid');
  await call(db,'manage',{token:owner,body:{action:'invite',email:'activate.me@example.invalid',delivery:'email'}});
  // Capture the token the way the real worker would receive it, before the sink redacts it.
  const {invitationMail}=await import('../server/alerts.js');
  const {ids:[id]}=await invitationMail(db,{action:'listInvitations'},workerKey);
  const {invitation}=await invitationMail(db,{action:'prepareInvitation',id},workerKey);
  assert.match(redactLink(inviteLink(invitation.token)),/#invite=\[redacted\]$/);
  const activated=await call(db,'activate',{body:{email:'activate.me@example.invalid',token:invitation.token,password:'synthetic password 1'}});
  assert.equal(activated.status,200);
});

test('the sink table refuses a link that still carries a token, and replays record nothing',async t=>{
  const {db}=await staging(t);
  const job={template:'learner-invite',jobId:'job-1',audience:'learner',link:'/orientation/activate#invite=abc'};
  assert.equal(await recordSink(db,job),1);
  assert.equal(await recordSink(db,job),0);
  await assert.rejects(db.query(`INSERT INTO staging.mail_sink(template,job_id,audience,link_path)
    VALUES ('learner-invite','job-2','learner','/orientation/activate#invite=abc')`),{code:'23514'});
  await assert.rejects(db.query(`INSERT INTO staging.mail_sink(template,job_id,audience,link_path)
    VALUES ('learner-invite','job-3','learner','https://www.example.invalid/x')`),{code:'23514'});
});

test('redactLink keeps only the path and removes any token',()=>{
  assert.equal(redactLink('/orientation/activate#invite=secret-token'),'/orientation/activate#invite=[redacted]');
  assert.equal(redactLink('https://www.example.invalid/orientation/activate?x=1#invite=secret'),'/orientation/activate#invite=[redacted]');
  assert.equal(redactLink('/orientation/start'),'/orientation/start');
  assert.equal(redactLink('/orientation/start?token=secret'),'/orientation/start');
});

test('the worker key fingerprint comes from configuration, and staging\'s key is refused without it',async t=>{
  const header='Bearer '+workerKey;
  assert.equal(authorizeNotifier(header,env),workerKey);
  // Unset, the restaurant's fingerprint applies unchanged, so staging's key is refused.
  assert.throws(()=>authorizeNotifier(header,{}),{status:403});
  assert.equal(workerFingerprint({}),workerFingerprint({ORIENTATION_WORKER_FINGERPRINT:''}));
  // A malformed fingerprint authorizes nobody rather than falling back.
  assert.equal(workerFingerprint({ORIENTATION_WORKER_FINGERPRINT:'not-a-hash'}),null);
  assert.throws(()=>authorizeNotifier(header,{ORIENTATION_WORKER_FINGERPRINT:'not-a-hash'}),{status:403});
  assert.throws(()=>authorizeNotifier('Bearer '+'f'.repeat(72),env),{status:403});
  const {db}=await staging(t);
  await assert.rejects(deliverPending(db,{workerKey:'e'.repeat(72),env}),{status:403});
  // Through the alerts op, with staging's key.
  const listed=await call(db,'alerts',{body:{action:'listInvitations'},headers:{authorization:header}});
  assert.equal(listed.status,200);
  assert.deepEqual(listed.body,{ids:[]});
  assert.equal((await call(db,'alerts',{body:{action:'listInvitations'},headers:{authorization:'Bearer '+'a'.repeat(72)}})).status,403);
});
