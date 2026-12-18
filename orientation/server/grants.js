import {recheckCapability} from './access.js';
import {command} from './commands.js';
import {transaction} from './transaction.js';
import {normalize,reasonText,requireValue,validUuid} from './values.js';

// Which capability may hand out each role. Owner and learner are not granted here:
// owner access comes only from a manager account, and every account is a learner.
const grantable={trainer:'grants.staff',shift_leader:'grants.staff',admin:'grants.admin'};
const scopeKey=/^[a-z0-9][a-z0-9-]{0,63}$/;
const noAccess='You do not have access to change this.';

function grantRequest(input){
  const role=input.role;
  requireValue(Object.hasOwn(grantable,role),400,'Choose trainer, shift leader or admin access.');
  const kind=input.scope?.kind??'restaurant';
  const key=kind==='restaurant'?'':input.scope?.key;
  requireValue(['restaurant','area','station'].includes(kind)&&(kind==='restaurant'||scopeKey.test(key||'')),400,
    'Choose the whole restaurant, an area or a station.');
  requireValue(role!=='admin'||kind==='restaurant',400,'Admin access always covers the whole restaurant.');
  const validUntil=input.validUntil??null;
  requireValue(validUntil===null||(typeof validUntil==='string'&&Date.parse(validUntil)>Date.now()),400,'Choose an end date in the future, or none.');
  const email=normalize(input.email);
  requireValue(email&&email.length<=254,400,'Enter the person\'s sign-in address.');
  return {email,role,scope:{kind,key},validUntil,reason:reasonText(input.reason)};
}

const inForce=`g.valid_from<=now() AND (g.valid_until IS NULL OR g.valid_until>now())
  AND NOT EXISTS (SELECT 1 FROM orientation.grant_revocations r WHERE r.grant_id=g.id)`;

export async function grants(db,actor,input){
  const action=input?.action;
  requireValue(['list','grant','revoke'].includes(action),400,'Choose a grant action.');
  if(action==='list')return transaction(db,async client=>{
    await recheckCapability(client,actor.email,'grants.staff',noAccess);
    const {rows}=await client.query(`SELECT g.id,l.email,g.role,g.scope_kind AS "scopeKind",g.scope_key AS "scopeKey",
        g.valid_from AS "validFrom",g.valid_until AS "validUntil",g.granted_at AS "grantedAt",g.reason
      FROM orientation.grants g JOIN orientation.logins l ON l.person_id=g.person_id AND l.valid_until IS NULL
      WHERE g.role<>'learner' AND ${inForce} ORDER BY l.email,g.role,g.granted_at`);
    return {grants:rows};
  });
  if(action==='grant'){
    const request=grantRequest(input);
    return transaction(db,async client=>{
      const access=await recheckCapability(client,actor.email,grantable[request.role],noAccess);
      return command(client,{personId:access.personId,commandId:input.commandId,op:'grants.grant',request},async()=>{
        const target=(await client.query(`SELECT l.person_id FROM orientation.accounts a
          JOIN orientation.logins l ON l.email=a.email AND l.valid_until IS NULL
          WHERE a.email=$1 AND a.active FOR SHARE OF a`,[request.email])).rows[0];
        requireValue(target,404,'No active person signs in with that address.');
        requireValue(target.person_id!==access.personId,403,'Nobody can grant access to themselves.');
        const {rows:[grant]}=await client.query(`INSERT INTO orientation.grants
            (person_id,role,scope_kind,scope_key,valid_until,granted_by,reason)
          VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id,role,scope_kind AS "scopeKind",scope_key AS "scopeKey",
            valid_from AS "validFrom",valid_until AS "validUntil"`,
          [target.person_id,request.role,request.scope.kind,request.scope.key,request.validUntil,access.personId,request.reason]);
        return {grant:{...grant,email:request.email}};
      });
    });
  }
  requireValue(validUuid(input.grantId),400,'Choose a grant to revoke.');
  const request={grantId:input.grantId.toLowerCase(),reason:reasonText(input.reason)};
  return transaction(db,async client=>{
    // Any granter may reach this point; the grant's role decides below whether they may revoke it.
    const access=await recheckCapability(client,actor.email,'grants.staff',noAccess);
    return command(client,{personId:access.personId,commandId:input.commandId,op:'grants.revoke',request},async()=>{
      const grant=(await client.query('SELECT id,role FROM orientation.grants WHERE id=$1',[request.grantId])).rows[0];
      requireValue(grant,404,'Grant not found.');
      requireValue(Object.hasOwn(grantable,grant.role)&&access.capabilities.has(grantable[grant.role]),403,noAccess);
      // Checked before locking, so nobody can hold a lock on a grant they may not revoke.
      // The lock waits for any write its holder has in flight under this grant.
      await client.query('SELECT 1 FROM orientation.grants WHERE id=$1 FOR UPDATE',[grant.id]);
      const revoked=await client.query(`INSERT INTO orientation.grant_revocations(grant_id,revoked_by,reason)
        VALUES ($1,$2,$3) ON CONFLICT (grant_id) DO NOTHING RETURNING revoked_at AS "revokedAt"`,
        [grant.id,access.personId,request.reason]);
      requireValue(revoked.rowCount===1,409,'This access was already revoked.');
      return {revoked:{id:grant.id,...revoked.rows[0]}};
    });
  });
}
