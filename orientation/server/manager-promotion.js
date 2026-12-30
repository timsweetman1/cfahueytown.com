import {readFile} from 'node:fs/promises';
import {digest,requireValue,validUuid} from './values.js';

const schema=await readFile(new URL('./migrations/035-manager-promotions.sql',import.meta.url),'utf8');
const identityError='This manager sign-in needs to be reviewed.';

// Take the migration lock before the account lock, so the grant backfill and a
// live promotion see each other's committed work at every migration boundary.
export async function lockManagerPromotion(client,email,config){
  const addressHash=digest(email);
  const promotion=config?.managers?.find(m=>m.addressHash===addressHash&&validUuid(m.promotionId));
  if(!promotion)return null;
  await client.query('SELECT pg_advisory_xact_lock(61723091)');
  return promotion.promotionId;
}

// Called only after the account's password or setup token has been verified
// and its active account row locked. A true result retires the old sessions.
export async function promoteVerifiedManager(client,email,id){
  if(!id)return false;
  const {rows:[tables]}=await client.query(`SELECT
    to_regclass('orientation.manager_promotions') IS NOT NULL AS receipts,
    to_regclass('orientation.logins') IS NOT NULL AS logins,
    to_regclass('orientation.grants') IS NOT NULL AS grants`);
  let personId=null;
  if(tables.logins){
    const {rows}=await client.query(`SELECT person_id,valid_until IS NULL AND valid_from<=now() AS current
      FROM orientation.logins WHERE email=$1 FOR SHARE`,[email]);
    requireValue(rows.length===1&&rows[0].current,409,identityError);
    personId=rows[0].person_id;
  }

  if(!tables.receipts)await client.query(schema);
  const receipt=await client.query(`INSERT INTO orientation.manager_promotions(promotion_id,email,person_id)
    VALUES ($1,$2,$3) ON CONFLICT (promotion_id) DO NOTHING RETURNING promotion_id`,[id,email,personId]);
  if(!receipt.rowCount){
    const {rows:[prior]}=await client.query('SELECT email,person_id FROM orientation.manager_promotions WHERE promotion_id=$1',[id]);
    requireValue(prior.email===email&&(!prior.person_id||prior.person_id===personId),409,identityError);
    return false;
  }

  let added=false;
  if(tables.grants){
    // An expired or revoked owner grant remains authoritative even when it
    // predates this release. Keep every earlier grant and its original scope.
    const {rows}=await client.query(`SELECT g.id,EXISTS (SELECT 1 FROM orientation.active_grants a WHERE a.id=g.id) AS active
      FROM orientation.grants g WHERE g.person_id=$1 AND g.role='owner' FOR SHARE OF g`,[personId]);
    if(rows.length&&!rows.some(grant=>grant.active))return false;
    if(!rows.length){
      const grant=await client.query(`INSERT INTO orientation.grants(id,person_id,role,scope_kind,reason)
        VALUES ($1,$2,'owner','restaurant','Manager access approved in release configuration')
        ON CONFLICT (id) DO NOTHING RETURNING id`,[id,personId]);
      requireValue(grant.rowCount===1,409,identityError);
      added=true;
    }
  }
  const changed=await client.query('UPDATE orientation.accounts SET manager=true WHERE email=$1 AND active AND NOT manager',[email]);
  return added||changed.rowCount>0;
}
