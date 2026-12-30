import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {validEmail} from './people.js';
import {transaction} from './transaction.js';
import {digest,normalize,requireValue} from './values.js';

const schema=await readFile(new URL('./migrations/034-password-resets.sql',import.meta.url),'utf8');
const installed=new WeakSet();
export async function hasRecoverySchema(db){
  if(installed.has(db))return true;
  const {rows:[{present}]}=await db.query("SELECT to_regclass('orientation.password_resets') IS NOT NULL AS present");
  if(present)installed.add(db);
  return present;
}
async function ensureRecoverySchema(db){
  if(await hasRecoverySchema(db))return;
  await transaction(db,async client=>{
    await client.query('SELECT pg_advisory_xact_lock(61723091)');
    if(!await hasRecoverySchema(client))await client.query(schema);
  });
  installed.add(db);
}
function designatedManager(email,config){
  return Date.parse(config.expires)>Date.now()&&config.managers.some(manager=>manager.addressHash===digest(email));
}

export async function requestPasswordReset(db,input,config){
  const email=normalize(input.email);
  requireValue(validEmail(email),400,'Enter one valid email address.');
  await ensureRecoverySchema(db);
  return transaction(db,async client=>{
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',[email]);
    const {rows:[account]}=await client.query(`SELECT active, (password_hash IS NOT NULL OR invite_expires IS NOT NULL) AS eligible
      FROM orientation.accounts WHERE email=$1 FOR UPDATE`,[email]);
    const bootstrap=!account;
    if(account && (!account.active||!account.eligible))return null;
    if(bootstrap&&!designatedManager(email,config))return null;
    const {rows:[previous]}=await client.query(`SELECT id,bootstrap,sent_at,
      expires>clock_timestamp() AS valid, greatest(requested_at,sent_at)<=now()-interval '10 minutes' AS can_resend
      FROM orientation.password_resets WHERE email=$1 FOR UPDATE`,[email]);
    if(previous?.valid&&previous.bootstrap===bootstrap){
      // Retry an unsent wake immediately. The private sender serializes jobs and
      // records a delivery receipt. Re-mailing a live link preserves its deadline.
      if(previous.sent_at){
        if(!previous.can_resend)return null;
        await client.query('UPDATE orientation.password_resets SET sent_at=NULL, requested_at=now() WHERE email=$1',[email]);
      }
      return {email,id:previous.id,bootstrap};
    }
    const id=randomUUID();
    await client.query(`INSERT INTO orientation.password_resets(email,id,bootstrap,expires)
      VALUES ($1,$2,$3,least(now()+interval '1 hour',$4::timestamptz))
      ON CONFLICT(email) DO UPDATE SET id=excluded.id, bootstrap=excluded.bootstrap, requested_at=now(),
        expires=excluded.expires, token_hash=NULL, sent_at=NULL`,
      [email,id,bootstrap,bootstrap?config.expires:null]);
    return {email,id,bootstrap};
  });
}

// Caller holds the address lock and the account row, if present. A bootstrap
// invitation cannot alter an account created since the reset was requested.
export async function usePasswordReset(client,email,tokenHash,passwordHash,config,account){
  const {rows:[job]}=await client.query(`SELECT bootstrap FROM orientation.password_resets
    WHERE email=$1 AND token_hash=$2 AND expires>clock_timestamp() FOR UPDATE`,[email,tokenHash]);
  if(!job)return false;
  if(job.bootstrap){
    if(account||!designatedManager(email,config))return false;
    const {rowCount}=await client.query(`INSERT INTO orientation.accounts(email,manager,password_hash)
      VALUES($1,true,$2) ON CONFLICT DO NOTHING`,[email,passwordHash]);
    if(!rowCount)return false;
    await client.query('DELETE FROM orientation.password_resets WHERE email=$1',[email]);
    return true;
  }
  if(!account?.active)return false;
  // The credentials trigger removes this reset in the same transaction.
  await client.query(`UPDATE orientation.accounts SET password_hash=$2,invite_hash=NULL,invite_expires=NULL
    WHERE email=$1`,[email,passwordHash]);
  return true;
}
