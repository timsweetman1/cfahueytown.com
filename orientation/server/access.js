import {hasPeople} from './persons.js';
import {requireValue} from './values.js';

// What each role may do. Later deliverables add their own capabilities here;
// scoped checks (which station, which assignment) live with the data they guard.
const roleCapabilities={
  // Only the owner releases a course version or assigns people to one (decision 0005).
  owner:['roster.read','roster.write','identity.update','grants.staff','grants.admin','training.lead','training.observe','templates.publish','courses.release'],
  admin:['grants.staff'],
  shift_leader:['training.lead'],
  trainer:['training.observe'],
  learner:[],
};
// The first screen, by the most senior role a person holds.
const homes=[['owner','owner'],['admin','admin'],['shift_leader','leader'],['trainer','trainer']];

// Pure: the roles in force to the capabilities and home screen `state` returns.
export function accessFor(roles){
  const held=new Set(roles);
  const capabilities=new Set(['course.take']);
  for(const role of held)for(const capability of roleCapabilities[role]||[])capabilities.add(capability);
  return {roles:held,capabilities,home:homes.find(([role])=>held.has(role))?.[1]||'learner'};
}
// Until `npm run db:migrate` adds people and grants, access comes from the
// manager flag exactly as it always has.
export function legacyAccess(manager){
  return {personId:null,roles:new Set(manager?['owner']:[]),home:manager?'owner':'learner',
    capabilities:new Set(['course.take',...(manager?['roster.read','roster.write']:[])])};
}

const signedInPerson=`SELECT l.person_id FROM orientation.accounts a
  JOIN orientation.logins l ON l.email=a.email AND l.valid_until IS NULL
  WHERE a.email=$1 AND a.active`;
const grantsInForce=`SELECT g.role FROM orientation.grants g WHERE g.person_id=$1
  AND g.valid_from<=now() AND (g.valid_until IS NULL OR g.valid_until>now())
  AND NOT EXISTS (SELECT 1 FROM orientation.grant_revocations r WHERE r.grant_id=g.id)`;

// Access for the active account holding `email` now, or null. Inside a write
// transaction pass lock:true. The actor's account and grants then stay share-locked
// until commit, so a revocation or deactivation waits for this write to finish, and
// a revocation that committed first is seen: the roles are read in a new statement
// after the lock is granted.
export async function accessOf(db,email,{lock=false}={}){
  if(!lock){
    const {rows:[person]}=await db.query(`SELECT p.person_id,
      ARRAY(SELECT g.role FROM orientation.active_grants g WHERE g.person_id=p.person_id) AS roles
      FROM (${signedInPerson}) p`,[email]);
    return person?{personId:person.person_id,...accessFor(person.roles)}:null;
  }
  const person=(await db.query(signedInPerson+' FOR SHARE OF a',[email])).rows[0];
  if(!person)return null;
  await db.query('SELECT 1 FROM orientation.grants WHERE person_id=$1 FOR SHARE',[person.person_id]);
  const {rows}=await db.query(grantsInForce,[person.person_id]);
  return {personId:person.person_id,...accessFor(rows.map(row=>row.role))};
}

export function requireCapability(access,capability,message='You do not have access to this.'){
  requireValue(access?.capabilities instanceof Set&&access.capabilities.has(capability),403,message);
}
// The second check, made inside the write transaction against current grants.
export async function recheckCapability(client,email,capability,message){
  const access=await accessOf(client,email,{lock:true});
  requireCapability(access,capability,message);
  return access;
}

const managerOnly='Manager sign-in required.';
// The in-transaction check for the original manager writes. The account must still
// be an active manager, as before. Once grants exist they decide too, so a revoked
// owner grant stops these writes even though the manager flag is unchanged.
// Returns whether the people schema is present, which callers use to pick SQL.
export async function recheckOwner(client,actor,capability='roster.write'){
  const current=await client.query('SELECT 1 FROM orientation.accounts WHERE email=$1 AND active AND manager FOR SHARE',[actor.email]);
  requireValue(current.rowCount===1,403,managerOnly);
  const people=await hasPeople(client);
  if(people)await recheckCapability(client,actor.email,capability,managerOnly);
  return people;
}
