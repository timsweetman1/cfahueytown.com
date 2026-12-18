import {evidence} from './cycles.js';
import {requireDisposable} from './environment.js';
import {manifestHash,publicCourse,sha256,validateManifest} from './manifest.js';
import {hasPeople} from './persons.js';
import {transaction} from './transaction.js';
import {reasonText,requireValue,validUuid} from './values.js';

// Course versions beside 2026-11-16.1. A version's activity rows use the bare
// version name as their key, which has no dot, so they never mix with the
// original course or its recertification rounds.
const versionLock=61723095;
function versionError(message){const error=new Error(message);error.code='ORIENTATION_COURSE_VERSION';return error}

const installed=new WeakSet();
async function hasVersions(db){
  if(installed.has(db))return true;
  const {rows:[row]}=await db.query("SELECT to_regclass('orientation.course_assignments') IS NOT NULL AS ready");
  if(row.ready)installed.add(db);
  return row.ready;
}

// Only immutable version content is shared in process, one manifest per pool.
// Never remember a person's pin, permission, release status or progress.
const manifests=new WeakMap();

// Writes a version as a draft with its caption and transcript files. Writing the
// same manifest and files again changes nothing. A different manifest under a
// name already used is refused: a change is always a new version.
export async function writeVersion(db,{manifest,files,by=null,reason}){
  const needed=validateManifest(manifest);
  const hash=manifestHash(manifest);
  const bytes=new Map(files.map(f=>[f.name,f.bytes]));
  for(const {name,sha256:expected} of needed){
    if(!bytes.has(name))throw versionError(`The manifest lists ${name}, which was not supplied.`);
    if(sha256(bytes.get(name))!==expected)throw versionError(`${name} does not match the hash in the manifest.`);
  }
  if(bytes.size!==needed.length)throw versionError('A file was supplied that the manifest does not list.');
  return transaction(db,async client=>{
    await client.query('SELECT pg_advisory_xact_lock($1,hashtext($2))',[versionLock,manifest.version]);
    const prior=(await client.query('SELECT manifest_sha256 FROM orientation.course_versions WHERE version=$1',[manifest.version])).rows[0];
    if(prior){
      if(prior.manifest_sha256!==hash)throw versionError(`Version ${manifest.version} already exists with a different manifest. Name a new version.`);
      return {version:manifest.version,written:0};
    }
    await client.query('INSERT INTO orientation.course_versions(version,manifest,manifest_sha256,steps,created_by) VALUES ($1,$2,$3,$4,$5)',
      [manifest.version,JSON.stringify(manifest),hash,manifest.steps.length,by]);
    for(const {name} of needed){
      await client.query('INSERT INTO orientation.course_files(version,name,bytes,sha256) VALUES ($1,$2,$3,$4)',
        [manifest.version,name,bytes.get(name),sha256(bytes.get(name))]);
    }
    await client.query("INSERT INTO orientation.course_version_status(version,status,set_by,reason) VALUES ($1,'draft',$2,$3)",
      [manifest.version,by,reasonText(reason)]);
    return {version:manifest.version,written:1+needed.length};
  });
}

export async function versionStatus(db,version){
  return (await db.query('SELECT status FROM orientation.course_version_status WHERE version=$1 ORDER BY id DESC LIMIT 1',[version])).rows[0]?.status??null;
}
// Draft to published, or either to disabled, as a dated event. Nobody's pin moves.
export async function setVersionStatus(db,{version,status,by=null,reason}){
  requireValue(['published','disabled'].includes(status),400,'Choose published or disabled.');
  return transaction(db,async client=>{
    await client.query('SELECT pg_advisory_xact_lock($1,hashtext($2))',[versionLock,version]);
    const current=await versionStatus(client,version);
    requireValue(current,404,'Course version not found.');
    if(current===status)return {version,status,changed:false};
    await client.query('INSERT INTO orientation.course_version_status(version,status,set_by,reason) VALUES ($1,$2,$3,$4)',
      [version,status,by,reasonText(reason)]);
    return {version,status,changed:true};
  });
}

// Pins a person to a version. A draft can be assigned only on a staging or test
// database, so a draft never reaches a real learner. Assigning the same version
// again writes nothing.
export async function assignVersion(db,{personId,version,by=null,reason}){
  requireValue(validUuid(personId),400,'Choose a person.');
  return transaction(db,async client=>{
    await client.query('SELECT pg_advisory_xact_lock($1,hashtext($2))',[versionLock,personId]);
    const status=await versionStatus(client,version);
    requireValue(status,404,'Course version not found.');
    requireValue(status!=='disabled',409,'This course version is disabled.');
    if(status==='draft')await requireDisposable(client);
    const pinned=(await client.query('SELECT version FROM orientation.course_assignments WHERE person_id=$1 ORDER BY id DESC LIMIT 1',[personId])).rows[0];
    if(pinned?.version===version)return {personId,version,written:0};
    await client.query('INSERT INTO orientation.course_assignments(person_id,version,assigned_by,reason) VALUES ($1,$2,$3,$4)',
      [personId,version,by,reasonText(reason)]);
    return {personId,version,written:1};
  });
}

const currentPin=`FROM orientation.logins l
  JOIN LATERAL (SELECT version FROM orientation.course_assignments a WHERE a.person_id=l.person_id ORDER BY a.id DESC LIMIT 1) ca ON true
  JOIN LATERAL (SELECT status FROM orientation.course_version_status s WHERE s.version=ca.version ORDER BY s.id DESC LIMIT 1) st ON true`;
const openLogin='l.email=$1 AND l.valid_until IS NULL';

// The version the person signing in as `email` is pinned to, or null for
// 2026-11-16.1. Draft versions count only on a staging or test database.
export async function pinnedVersion(db,email){
  if(!await hasPeople(db)||!await hasVersions(db))return null;
  const cached=manifests.get(db);
  const {rows:[row]}=await db.query(`SELECT ca.version,st.status,v.manifest_sha256,
      CASE WHEN v.manifest_sha256=$2 AND v.version=$3 THEN NULL ELSE v.manifest END AS manifest
    ${currentPin} JOIN orientation.course_versions v ON v.version=ca.version
    WHERE ${openLogin}`,[email,cached?.hash,cached?.version]);
  if(!row)return null;
  if(row.status==='draft'&&!await disposableDatabase(db))return null;
  if(row.manifest)manifests.set(db,{version:row.version,hash:row.manifest_sha256,manifest:row.manifest});
  return {version:row.version,status:row.status,manifest:row.manifest??cached.manifest};
}
async function disposableDatabase(db){
  try{await requireDisposable(db);return true}catch(error){if(error.code==='ORIENTATION_ENVIRONMENT')return false;throw error}
}

const stepsReached=async(db,email,version)=>Number((await db.query(
  `SELECT coalesce(max(step)+1,0) AS pos FROM orientation.activity WHERE email=ANY(orientation.person_emails($1)) AND version=$2 AND passed`,
  [email,version])).rows[0].pos);
export {stepsReached};

// The course op's answer for a pinned learner. A disabled version keeps the pin
// and every record, and shows a pause instead of steps.
export async function versionedCourse(db,email,pin){
  const total=pin.manifest.steps.length;
  const initial=await stepsReached(db,email,pin.version);
  const signoff=initial===total?await evidence(db,email,pin.version,total):null;
  const base={version:pin.version,cycle:1,cycleKey:pin.version,initial,signoff,total,status:pin.status};
  if(pin.status==='disabled')return {...base,steps:[],names:[],ack:[],paused:true};
  return {...publicCourse(pin.manifest),...base};
}

// Progress for a pinned learner, with the same rules as the original course:
// linear, scored on the server, and idempotent by the client's request id.
export async function versionedProgress(db,email,pin,input){
  const steps=pin.manifest.steps,step=steps[input.step],total=steps.length;
  requireValue(pin.status!=='disabled',409,'This course is paused. Your progress is saved.');
  requireValue(Number.isInteger(input.step)&&step&&validUuid(input.id),400,'Invalid course step.');
  let passed=true,response='',explanation='';
  if(step.kind==='quiz'){
    requireValue(Number.isInteger(input.answer)&&input.answer>=0&&input.answer<step.choices.length,400,'Choose an answer.');
    passed=input.answer===step.answer;response=String(input.answer);explanation=step.explanation||'';
  }else if(step.kind==='finish'){
    const ack=pin.manifest.acknowledgments;
    requireValue(Array.isArray(input.agreed)&&input.agreed.length===ack.length&&input.agreed.every(a=>a===true),400,'Review each acknowledgment.');
    response=JSON.stringify(ack);
  }
  return transaction(db,async client=>{
    const locked=await client.query('SELECT 1 FROM orientation.accounts WHERE email=$1 AND active FOR UPDATE',[email]);
    requireValue(locked.rowCount,401,'Sign in again to continue.');
    // A new statement after the account lock observes any committed winner.
    // Revalidate the pin and read both the cursor and replay in that snapshot.
    const {rows:[now]}=await client.query(`WITH aliases AS MATERIALIZED (SELECT orientation.person_emails($1) AS emails)
      SELECT ca.version,st.status,
        (SELECT coalesce(max(step)+1,0) FROM orientation.activity
          WHERE email=ANY(aliases.emails) AND version=ca.version AND passed) AS pos,
        prior.step,prior.passed
      ${currentPin} CROSS JOIN aliases
      LEFT JOIN LATERAL (SELECT step,passed FROM orientation.activity
        WHERE email=ANY(aliases.emails) AND version=ca.version AND request_id=$2 LIMIT 1) prior ON true
      WHERE ${openLogin}`,[email,input.id]);
    requireValue(now?.version===pin.version&&(input.cycleKey??pin.version)===pin.version
      &&(now.status!=='draft'||await disposableDatabase(client)),409,'Your assignment changed. Reopen orientation.');
    requireValue(now.status!=='disabled',409,'This course is paused. Your progress is saved.');
    const current=now.pos;
    requireValue(input.step<=current,409,'Complete the previous step first.');
    const receipt=async at=>at===total?evidence(client,email,pin.version,total):null;
    if(now.step!=null){
      requireValue(now.step===input.step,409,'Refresh the course and retry.');
      return {next:current,passed:now.passed,explanation,signoff:await receipt(current)};
    }
    if(input.step<current)return {next:current,passed:true,explanation,signoff:await receipt(current)};
    await client.query('INSERT INTO orientation.activity(email,version,request_id,step,passed,response) VALUES($1,$2,$3,$4,$5,$6)',
      [email,pin.version,input.id,input.step,passed,response]);
    if(step.kind==='finish'){
      await client.query(`INSERT INTO orientation.completion_alerts(id,email,version,completed_at)
        VALUES ($1,$2,$3,now()) ON CONFLICT (email,version) DO NOTHING`,[input.id,email,pin.version]);
    }
    return {next:current+Number(passed),passed,explanation,signoff:step.kind==='finish'?await evidence(client,email,pin.version,total):null};
  });
}
