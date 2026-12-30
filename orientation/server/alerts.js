import {createHmac} from 'node:crypto';
import {transaction} from './transaction.js';
import {hasRecoverySchema} from './password-recovery.js';
import {digest,requireValue} from './values.js';

// Fingerprint of the random key held by the restaurant's private mail worker.
// ORIENTATION_WORKER_FINGERPRINT replaces it, so staging runs its own synthetic
// worker key and never accepts the restaurant's. Unset, production is unchanged.
const restaurantWorker='199d5d48c01049dbe62e5d682ff7ed32f95b664626297c491fe650ca86431e1a';
export function workerFingerprint(env=process.env){
  const configured=env.ORIENTATION_WORKER_FINGERPRINT;
  if(configured===undefined||configured==='')return restaurantWorker;
  // A malformed value authorizes nobody rather than falling back.
  return /^[a-f0-9]{64}$/.test(configured)?configured:null;
}
export function authorizeNotifier(header,env=process.env){
  const token=typeof header==='string'&&/^Bearer ([a-f0-9-]{72})$/.exec(header)?.[1];
  const expected=workerFingerprint(env);
  requireValue(token&&expected&&digest(token)===expected,403,'Notification worker authorization required.');
  return token;
}
export async function completionAlerts(db,input){
  if(input.action==='list'){
    const result=await db.query(`SELECT id,email,completed_at FROM orientation.completion_alerts
      WHERE sent_at IS NULL ORDER BY completed_at,id LIMIT 25`);
    return {alerts:result.rows};
  }
  requireValue(input.action==='sent'&&typeof input.id==='string'&&
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(input.id),400,'Invalid receipt.');
  const result=await db.query(`UPDATE orientation.completion_alerts SET sent_at=coalesce(sent_at,now())
    WHERE id=$1 RETURNING id`,[input.id]);
  requireValue(result.rowCount===1,404,'Alert not found.');
  return {ok:true};
}

const validId=value=>typeof value==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
export async function invitationMail(db,input,workerKey){
  if(input.action==='configureInvitations'){
    requireValue(typeof input.url==='string'&&/^https:\/\/script\.google\.com\/macros\/s\/[\w-]{35,160}\/exec$/.test(input.url)
      &&typeof input.wake==='string'&&/^[a-f0-9-]{72}$/.test(input.wake),400,'Invalid sender configuration.');
    await db.query(`INSERT INTO orientation.mail_delivery VALUES(true,$1,$2) ON CONFLICT(singleton)
      DO UPDATE SET endpoint=excluded.endpoint,wake_key=excluded.wake_key`,[input.url,input.wake]);
    return {ok:true};
  }
  if(input.action==='listInvitations'){
    const recovery=await hasRecoverySchema(db);
    const result=await db.query(`SELECT id FROM (SELECT i.id,i.requested_at FROM orientation.invitation_emails i JOIN orientation.accounts a USING(email)
      WHERE i.sent_at IS NULL AND a.active AND a.password_hash IS NULL AND a.invite_expires>now()
      ${recovery?'UNION ALL SELECT id,requested_at FROM orientation.password_resets WHERE sent_at IS NULL AND expires>now()':''}
      ) jobs ORDER BY requested_at,id LIMIT 25`);
    return {ids:result.rows.map(row=>row.id)};
  }
  requireValue(validId(input.id),400,'Invalid invitation.');
  if(input.action==='invitationSent'){
    const receipt=await db.query('UPDATE orientation.invitation_emails SET sent_at=coalesce(sent_at,now()) WHERE id=$1',[input.id]);
    if(!receipt.rowCount&&await hasRecoverySchema(db))await db.query('UPDATE orientation.password_resets SET sent_at=coalesce(sent_at,now()) WHERE id=$1',[input.id]);
    return {ok:true};
  }
  requireValue(input.action==='prepareInvitation',400,'Invalid action.');
  return transaction(db,async client=>{
    // Lock the account first, matching the manager's ordering during a resend or revocation.
    const row=(await client.query(`SELECT a.email FROM orientation.invitation_emails i JOIN orientation.accounts a USING(email)
      WHERE i.id=$1 AND i.sent_at IS NULL AND a.active AND a.password_hash IS NULL AND a.invite_expires>now()
      FOR UPDATE OF a`,[input.id])).rows[0];
    if(!row){
      if(!await hasRecoverySchema(client))return {invitation:null};
      const token=createHmac('sha256',workerKey).update('password-reset:'+input.id).digest('base64url');
      const {rows:[job]}=await client.query(`UPDATE orientation.password_resets SET token_hash=$2
        WHERE id=$1 AND expires>now() AND sent_at IS NULL RETURNING email,expires`,[input.id,digest(token)]);
      return {invitation:job?{...job,token}:null};
    }
    const token=createHmac('sha256',workerKey).update('learner-invite:'+input.id).digest('base64url');
    const result=await client.query(`UPDATE orientation.accounts SET invite_hash=$2 WHERE email=$1 AND EXISTS
      (SELECT 1 FROM orientation.invitation_emails WHERE email=$1 AND id=$3 AND sent_at IS NULL) RETURNING invite_expires`,
      [row.email,digest(token),input.id]);
    if(!result.rows.length)return {invitation:null};
    return {invitation:{email:row.email,token,expires:result.rows[0].invite_expires}};
  });
}

export async function dispatchInvitation(db,job,{recovery=false}={}){
  try{
    const config=(await db.query('SELECT endpoint,wake_key FROM orientation.mail_delivery WHERE singleton')).rows[0];
    if(config){
      // Apps Script sends before returning a redirect to its plain-text response.
      await fetch(config.endpoint,{method:'POST',redirect:'manual',signal:AbortSignal.timeout(9000),
        headers:{'Content-Type':'application/json'},body:JSON.stringify({id:job.id,wake:config.wake_key})});
    }
    const table=recovery?'orientation.password_resets':'orientation.invitation_emails';
    const row=(await db.query(`SELECT sent_at FROM ${table} WHERE id=$1`,[job.id])).rows[0];
    return {email:job.email,status:row?.sent_at?'sent':'queued'};
  }catch{
    // The invitation transaction is already committed. The scheduled sender retries it.
    return {email:job.email,status:'queued'};
  }
}
