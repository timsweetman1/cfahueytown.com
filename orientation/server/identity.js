import {recheckCapability} from './access.js';
import {command} from './commands.js';
import {transaction} from './transaction.js';
import {digest,normalize,reasonText,requireValue} from './values.js';

const validEmail=e=>e.length<=254&&/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(e);
const noAccess='Only an owner can change someone\'s sign-in address.';

// An approved login change: the same person signs in with a new address from now on.
// Their orientation records stay where they are, keyed by the old address, and
// follow them through the login history. The old address is released for good,
// because records keyed by it would otherwise be read as a later holder's.
export async function identity(db,actor,input,config){
  requireValue(input?.action==='changeLogin',400,'Choose an identity action.');
  const from=normalize(input.email),to=normalize(input.newEmail);
  requireValue(validEmail(from)&&validEmail(to),400,'Enter the current and the new sign-in address.');
  requireValue(from!==to,400,'The new address must be different.');
  requireValue(!config.managers.some(m=>[digest(from),digest(to)].includes(m.addressHash)),403,'Manager accounts cannot be changed here.');
  const request={from,to,reason:reasonText(input.reason)};
  return transaction(db,async client=>{
    const access=await recheckCapability(client,actor.email,'identity.update',noAccess);
    return command(client,{personId:access.personId,commandId:input.commandId,op:'identity.changeLogin',request},async()=>{
      // The same per-address keys manage() and people() use, taken in sorted order.
      await client.query('SELECT pg_advisory_xact_lock(k) FROM (SELECT DISTINCT hashtext(e) AS k FROM unnest($1::text[]) AS t(e) ORDER BY k) AS locks',[[from,to]]);
      const current=(await client.query(`SELECT a.manager,a.password_hash,a.display_name,l.person_id FROM orientation.accounts a
        JOIN orientation.logins l ON l.email=a.email AND l.valid_until IS NULL WHERE a.email=$1 AND a.active FOR UPDATE OF a`,[from])).rows[0];
      requireValue(current,404,'No active person signs in with that address.');
      requireValue(!current.manager,403,'Manager accounts cannot be changed here.');
      const taken=await client.query(`SELECT 1 FROM orientation.accounts WHERE email=$1
        UNION ALL SELECT 1 FROM orientation.activity WHERE email=$1
        UNION ALL SELECT 1 FROM orientation.completion_alerts WHERE email=$1 LIMIT 1`,[to]);
      // An address with any course record, even imported history with no account, is
      // never handed to someone else: they would inherit what is filed under it.
      requireValue(!taken.rowCount,409,'That address is already in use. Choose a different one.');
      await client.query(`UPDATE orientation.logins SET valid_until=now(),closed_by=$2,close_reason=$3
        WHERE email=$1 AND valid_until IS NULL`,[from,access.personId,request.reason]);
      // The login opens first, so the new account row is recognised as this person.
      await client.query('INSERT INTO orientation.logins(person_id,email,opened_by,reason) VALUES ($1,$2,$3,$4)',
        [current.person_id,to,access.personId,request.reason]);
      await client.query('INSERT INTO orientation.accounts(email,password_hash,display_name) VALUES ($1,$2,$3)',
        [to,current.password_hash,current.display_name]);
      await client.query(`UPDATE orientation.accounts SET active=false,password_hash=NULL,invite_hash=NULL,invite_expires=NULL
        WHERE email=$1`,[from]);
      await client.query('DELETE FROM orientation.sessions WHERE email=$1',[from]);
      return {email:to,previous:from};
    });
  });
}
