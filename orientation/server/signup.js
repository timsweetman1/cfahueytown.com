import {readFile} from 'node:fs/promises';
import {recheckOwner} from './access.js';
import {newHireVersion} from './new-hires.js';
import {createNewLearners,unsafeName,validEmail} from './people.js';
import {transaction} from './transaction.js';
import {digest,normalize,requireValue,validUuid} from './values.js';

// Restaurant manager accounts designated to review new hire requests. Keep
// personal mailbox addresses out of the public site source and client bundle.
const reviewerHashes=new Set([
  '37be48a56ecbc1391e8938176a42520e17fe3cc3180a70814f0427170fe62b30',
  'b6eb708af8dab7683afec4c8179f9c77ea4639b171e8d98f1bdac9fb83cbda20',
  '2cb40fe2a8a86d901d04c756ca753da156339163e6e360c9bb35665fc7182871',
  '4f182449fdb1251f756b1932890808da0b9b0df2b30a9681fd59c4fba800ed5d'
]);
const forbidden='You do not have access to review signup requests.';
const signupSchema=await readFile(new URL('./migrations/033-signup-requests.sql',import.meta.url),'utf8');
const schemaReady=new WeakMap();

async function initializeSignups(db){
  const check=await db.query("SELECT to_regclass('orientation.signup_requests') IS NOT NULL AS installed");
  if(check.rows[0].installed)return;
  // Share the migration lock with store.initialize and the migration CLI.
  await transaction(db,async client=>{
    await client.query('SELECT pg_advisory_xact_lock(61723091)');
    await client.query(signupSchema);
  });
}
export function ensureSignupSchema(db){
  if(!schemaReady.has(db))schemaReady.set(db,initializeSignups(db).catch(error=>{
    schemaReady.delete(db);
    throw error;
  }));
  return schemaReady.get(db);
}

export function canReviewSignups(user,access,reviewers=reviewerHashes){
  return user?.manager===true&&access?.capabilities.has('roster.write')===true&&reviewers.has(digest(user.email));
}

function protectedAddress(email,config){
  const hash=digest(email);
  return reviewerHashes.has(hash)||config.managers.some(manager=>manager.addressHash===hash);
}

// Historical records can predate accounts, including records imported from a prior course.
const addressInUse=`EXISTS (SELECT 1 FROM orientation.accounts WHERE lower(btrim(email))=$1)
  OR EXISTS (SELECT 1 FROM orientation.activity WHERE email=$1)
  OR EXISTS (SELECT 1 FROM orientation.completion_alerts WHERE email=$1)`;

export async function requestAccess(db,input,config){
  const email=normalize(input?.email);
  const name=typeof input?.name==='string'?input.name.trim():'';
  requireValue(validEmail(email),400,'Enter one valid email address.');
  requireValue(name.length>0&&name.length<=150&&!unsafeName(input.name),400,'Enter your name in plain text, up to 150 characters.');
  await ensureSignupSchema(db);
  if(protectedAddress(email,config))return null;
  const {rows}=await db.query(`INSERT INTO orientation.signup_requests(email,name)
    SELECT $1,$2 WHERE NOT (${addressInUse}) ON CONFLICT(email) DO NOTHING RETURNING id`,[email,name]);
  return rows[0]?.id??null;
}

function requireReviewer(user,reviewers){
  requireValue(user?.manager===true&&reviewers.has(digest(user.email)),403,forbidden);
}

export async function signupRequests(db,user,{summary=false,reviewers=reviewerHashes}={}){
  requireReviewer(user,reviewers);
  await ensureSignupSchema(db);
  return transaction(db,async client=>{
    await recheckOwner(client,user);
    if(summary){
      const {rows:[row]}=await client.query("SELECT count(*)::int AS count FROM orientation.signup_requests WHERE status='pending'");
      return {count:row.count};
    }
    const {rows}=await client.query(`SELECT id,name,email,requested_at AS "requestedAt"
      FROM orientation.signup_requests WHERE status='pending' ORDER BY requested_at,id LIMIT 100`);
    return {requests:rows};
  });
}

export async function reviewSignup(db,user,input,config,reviewers=reviewerHashes){
  requireReviewer(user,reviewers);
  requireValue(validUuid(input?.id)&&['approve','decline'].includes(input.decision),400,'Choose a pending request and a decision.');
  await ensureSignupSchema(db);
  return transaction(db,async client=>{
    await recheckOwner(client,user);
    const {rows:[row]}=await client.query('SELECT email,name,status FROM orientation.signup_requests WHERE id=$1 FOR UPDATE',[input.id]);
    requireValue(row,404,'Signup request not found.');
    let status=input.decision==='approve'?'approved':'declined';
    if(row.status!=='pending'){
      requireValue(row.status===status||(row.status==='existing'&&input.decision==='approve'),409,'This request has already been reviewed. Refresh the list.');
      return {ok:true,status:row.status};
    }

    let invitation;
    if(input.decision==='approve'){
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',[row.email]);
      const inUse=(await client.query('SELECT ('+addressInUse+') AS used',[row.email])).rows[0].used;
      if(inUse||protectedAddress(row.email,config))status='existing';
      else{
        await createNewLearners(client,[row],email=>protectedAddress(email,config),user.email,newHireVersion());
        invitation=(await client.query('SELECT email,id FROM orientation.invitation_emails WHERE email=$1',[row.email])).rows[0];
      }
    }
    await client.query('UPDATE orientation.signup_requests SET status=$2, reviewed_by=$3, reviewed_at=now() WHERE id=$1',
      [input.id,status,user.email]);
    return {ok:true,status,invitation};
  });
}
