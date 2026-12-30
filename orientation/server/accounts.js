import {randomUUID,randomBytes,timingSafeEqual,scrypt as derive} from 'node:crypto';
import {promisify} from 'node:util';
import {accessFor,legacyAccess,recheckOwner} from './access.js';
import {newHireVersion,pinNewHires} from './new-hires.js';
import {hasPeople} from './persons.js';
import {lockManagerPromotion,promoteVerifiedManager} from './manager-promotion.js';
import {hasRecoverySchema,usePasswordReset} from './password-recovery.js';
import {transaction} from './transaction.js';
import {digest,normalize,requireValue} from './values.js';
export {digest,normalize,requireValue};
const scrypt=promisify(derive);
export const secret=()=>randomBytes(32).toString('base64url');
const validEmail=e=>e.length<=254&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
function passwordOK(value){return typeof value==='string' && [...value].length>=12 && Buffer.byteLength(value)<=512}
async function hash(password,salt) {
  const key=await scrypt(password,salt,32,{N:32768,r:8,p:3,maxmem:64*1024*1024});
  return key.toString('hex');
}
export async function limit(db,key,max) {
  const answer=await db.query(`INSERT INTO orientation.limits AS l VALUES ($1,1,now()+interval '10 minutes')
    ON CONFLICT(bucket) DO UPDATE SET count=CASE WHEN l.expires<now() THEN 1 ELSE l.count+1 END,
      expires=CASE WHEN l.expires<now() THEN excluded.expires ELSE l.expires END RETURNING count`,[digest(key)]);
  requireValue(answer.rows[0].count<=max,429,'Too many attempts. Try again in ten minutes.');
}
// Read the session, current login and live grants in one snapshot. Writes
// still lock and recheck the actor inside their own transaction.
export async function sessionAccess(db,cookie) {
  if(!/^[\w-]{43}$/.test(cookie||''))return {};
  const people=await hasPeople(db);
  const {rows:[row]}=await db.query(`SELECT a.email,a.manager
    ${people?',l.person_id,ARRAY(SELECT g.role FROM orientation.active_grants g WHERE g.person_id=l.person_id) AS roles':''}
    FROM orientation.sessions s JOIN orientation.accounts a USING(email)
    ${people?'JOIN orientation.logins l ON l.email=a.email AND l.valid_until IS NULL':''}
    WHERE s.token_hash=$1 AND s.expires>now() AND a.active`,[digest(cookie)]);
  if(!row)return {};
  const user={email:row.email,manager:row.manager};
  return {user,access:people?{personId:row.person_id,...accessFor(row.roles)}:legacyAccess(row.manager)};
}
export async function account(db,cookie) {
  return (await sessionAccess(db,cookie)).user??null;
}
async function session(db,email) {
  const token=secret();
  await db.query("DELETE FROM orientation.sessions WHERE expires<=now()");
  await db.query("INSERT INTO orientation.sessions VALUES ($1,$2,now()+interval '7 days')",[digest(token),email]);
  return token;
}
export async function login(db,input,config) {
  const email=normalize(input.email),password=input.password;
  requireValue(typeof password==='string' && Buffer.byteLength(password)<=512 && validEmail(email),401,'Email or password is incorrect.');
  const {rows}=await db.query('SELECT password_hash FROM orientation.accounts WHERE email=$1 AND active',[email]);
  const stored=rows[0]?.password_hash;
  const [salt,expected]=stored?.split('.')||['0'.repeat(32),'0'.repeat(64)];
  const actual=await hash(password,salt);
  requireValue(timingSafeEqual(Buffer.from(expected,'hex'),Buffer.from(actual,'hex')) && stored,401,'Email or password is incorrect.');
  return transaction(db,async client=>{
    const promotion=await lockManagerPromotion(client,email,config);
    const verified=await client.query('SELECT 1 FROM orientation.accounts WHERE email=$1 AND active AND password_hash=$2 FOR UPDATE',[email,stored]);
    requireValue(verified.rowCount,401,'Email or password is incorrect.');
    if(await promoteVerifiedManager(client,email,promotion))await client.query('DELETE FROM orientation.sessions WHERE email=$1',[email]);
    return session(client,email);
  });
}
export async function activate(db,input,config) {
  const email=normalize(input.email);
  requireValue(validEmail(email)&&typeof input.token==='string'&&/^[\w-]{43}$/.test(input.token),400,'Use the complete setup link from your manager.');
  requireValue(passwordOK(input.password),400,'Choose a password of at least 12 characters and no more than 512 bytes.');
  const tokenHash=digest(input.token);
  const manager=Date.parse(config.expires)>Date.now()&&config.managers.some(m=>!m.promotionId&&m.addressHash===digest(email)&&m.tokenHash===tokenHash);
  const salt=randomBytes(16).toString('hex');
  const stored=salt+'.'+await hash(input.password,salt);
  return transaction(db,async client=>{
    const promotion=await lockManagerPromotion(client,email,config);
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',[email]);
    if(manager) await client.query(`INSERT INTO orientation.accounts(email,manager,invite_hash,invite_expires)
      VALUES ($1,true,$2,$3) ON CONFLICT DO NOTHING`,[email,tokenHash,config.expires]);
    const updated=await client.query(`UPDATE orientation.accounts SET password_hash=$1,invite_hash=NULL,invite_expires=NULL
      WHERE email=$2 AND invite_hash=$3 AND invite_expires>now() AND active RETURNING email`,[stored,email,tokenHash]);
    if(!updated.rowCount){
      const {rows:[account]}=await client.query('SELECT active FROM orientation.accounts WHERE email=$1 FOR UPDATE',[email]);
      const recovered=await hasRecoverySchema(client)&&await usePasswordReset(client,email,tokenHash,stored,config,account);
      requireValue(recovered,400,'This setup link has expired or has already been used. Ask your manager for a new one.');
    }
    await promoteVerifiedManager(client,email,promotion);
    await client.query('DELETE FROM orientation.sessions WHERE email=$1',[email]);
    return session(client,email);
  });
}
// `newHire` is the version a brand-new account starts on (new-hires.js).
export async function manage(db,actor,input,config,{newHire=newHireVersion()}={}) {
  const email=normalize(input.email),action=input.action;
  requireValue(validEmail(email),400,'Enter a valid learner email.');
  requireValue(!config.managers.some(m=>m.addressHash===digest(email)),403,'Manager accounts cannot be changed here.');
  requireValue(['invite','resend','reset','revoke'].includes(action),400,'Choose an invitation action.');
  return transaction(db,async client=>{
    const people=await recheckOwner(client,actor);
    const emailInvite=input.delivery==='email'&&action!=='revoke';
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',[email]);
    // An address released by a sign-in change still files its earlier holder's records.
    if(people&&action!=='revoke'){
      const released=await client.query('SELECT orientation.address_released($1) AS released',[email]);
      requireValue(!released.rows[0].released,409,'This address moved to a new sign-in and cannot be given access again. Use a different address.');
    }
    if(emailInvite&&action==='invite'){
      const pending=await client.query(`SELECT i.id FROM orientation.invitation_emails i JOIN orientation.accounts a USING(email)
        WHERE i.email=$1 AND a.active AND a.password_hash IS NULL AND a.invite_expires>now()`,[email]);
      if(pending.rows.length)return {email,id:pending.rows[0].id};
    }
    const token=secret(), key=emailInvite?null:digest(token);
    if(action==='invite'||action==='resend') {
      const created=action==='invite'&&!(await client.query('SELECT 1 FROM orientation.accounts WHERE email=$1',[email])).rowCount;
      const changed=await client.query(`INSERT INTO orientation.accounts AS a(email,invite_hash,invite_expires)
        VALUES($1,$2,now()+interval '7 days') ON CONFLICT(email) DO UPDATE SET invite_hash=$2,
        invite_expires=excluded.invite_expires,active=true,password_hash=NULL
        WHERE NOT a.manager AND (NOT a.active OR a.password_hash IS NULL) RETURNING email`,[email,key]);
      requireValue(changed.rowCount,409,'This learner already has a password. Use Reset password if needed.');
      if(created)await pinNewHires(client,[email],{version:newHire,actorEmail:actor.email});
    }else{
      const changed=await client.query(action==='revoke'
        ?'UPDATE orientation.accounts SET active=false,invite_hash=NULL,invite_expires=NULL,password_hash=NULL WHERE email=$1 AND NOT manager'
        :"UPDATE orientation.accounts SET invite_hash=$2, invite_expires=now()+interval '7 days',password_hash=NULL WHERE email=$1 AND active AND NOT manager",
        action==='revoke'?[email]:[email,key]);
      requireValue(changed.rowCount,404,'Learner not found.');
    }
    await client.query('DELETE FROM orientation.sessions WHERE email=$1',[email]);
    if(emailInvite){
      const id=randomUUID();
      await client.query(`INSERT INTO orientation.invitation_emails(email,id) VALUES($1,$2)
        ON CONFLICT(email) DO UPDATE SET id=excluded.id,requested_at=now(),sent_at=NULL`,[email,id]);
      return {email,id};
    }
    await client.query('DELETE FROM orientation.invitation_emails WHERE email=$1',[email]);
    return action==='revoke'?{}:{token,email};
  });
}
