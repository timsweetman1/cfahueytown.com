import {pinPerson,versionStatus} from './course-versions.js';
import {hasVersions} from './cycles.js';
import {hasPeople} from './persons.js';

// Who starts on a course version without anyone assigning it by hand: only an
// account a manager creates from now on, by inviting one address or importing
// a CSV, while ORIENTATION_NEW_HIRE_VERSION names a published version. Every
// account that already exists keeps the course it has, and nobody is ever
// pinned by a deploy, a migration or a sign-in.
export const newHireReason='New hire: invited while this version is the new-hire course';

// Pure: the version new hires start on, or null when none is set.
export function newHireVersion(env=process.env){
  const name=typeof env.ORIENTATION_NEW_HIRE_VERSION==='string'?env.ORIENTATION_NEW_HIRE_VERSION.trim():'';
  return name||null;
}

let warned=false;
// Pins each just-created account in `emails` to `version`, inside the caller's
// transaction, so the account and its pin commit together. An address that
// already has course history (imported records, or an earlier holder's) is a
// returning learner, not a new hire, and is left on the course it has. Returns
// how many people were pinned.
export async function pinNewHires(client,emails,{version,actorEmail}){
  if(!version||!emails.length)return 0;
  if(!await hasPeople(client)||!await hasVersions(client))return 0;
  if(await versionStatus(client,version)!=='published'){
    // Names the setting, never its value or an address.
    if(!warned){warned=true;console.warn('ORIENTATION_NEW_HIRE_VERSION does not name a published course version, so new hires start on the slide course.')}
    return 0;
  }
  const by=(await client.query('SELECT person_id FROM orientation.logins WHERE email=$1 AND valid_until IS NULL',[actorEmail])).rows[0]?.person_id??null;
  let pinned=0;
  for(const email of emails){
    const {rows:[hire]}=await client.query(`SELECT l.person_id,
        EXISTS (SELECT 1 FROM orientation.activity a WHERE a.email=ANY(orientation.person_emails($1))) AS history
      FROM orientation.logins l WHERE l.email=$1 AND l.valid_until IS NULL`,[email]);
    if(!hire||hire.history)continue;
    pinned+=(await pinPerson(client,{personId:hire.person_id,version,by,reason:newHireReason})).written;
  }
  return pinned;
}
