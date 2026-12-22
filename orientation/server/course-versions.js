import {currentPin,evidence,hasVersions} from './cycles.js';
import {recordStep,stepsReached} from './course-progress.js';
import {disposableDatabase,requireDisposable} from './environment.js';
import {findPlaceholders,manifestHash,publicCourse,sha256,validateManifest} from './manifest.js';
import {hasPeople} from './persons.js';
import {transaction} from './transaction.js';
import {reasonText,requireValue,validUuid} from './values.js';

// Course versions beside 2026-11-16.1. A version's activity rows use the bare
// version name as their key, which has no dot, so they never mix with the
// original course or its recertification rounds.
const versionLock=61723095;
function versionError(message){const error=new Error(message);error.code='ORIENTATION_COURSE_VERSION';return error}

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
// Pure: the refusal for releasing a manifest that still has placeholders, or
// null when it has none. It names every place, so the owner knows what to fill.
export function releaseRefusal(manifest){
  const found=findPlaceholders(manifest);
  if(!found.length)return null;
  const error=new Error(`This version still has ${found.length} placeholder${found.length>1?'s':''}, so it cannot be released: ${found.map(p=>p.where).join(', ')}.`);
  error.status=409;
  error.detail={placeholders:found.map(({type,where})=>({type,where}))};
  return error;
}

// Draft to published, or either to disabled, as a dated event. Nobody's pin moves.
// Publishing is refused while any placeholder remains (decision 0004).
export async function setVersionStatus(db,{version,status,by=null,reason}){
  requireValue(['published','disabled'].includes(status),400,'Choose published or disabled.');
  return transaction(db,async client=>{
    await client.query('SELECT pg_advisory_xact_lock($1,hashtext($2))',[versionLock,version]);
    const current=await versionStatus(client,version);
    requireValue(current,404,'Course version not found.');
    if(current===status)return {version,status,changed:false};
    if(status==='published'){
      const {manifest}=(await client.query('SELECT manifest FROM orientation.course_versions WHERE version=$1',[version])).rows[0];
      const refusal=releaseRefusal(manifest);
      if(refusal)throw refusal;
    }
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

// The version the person signing in as `email` is pinned to, or null for
// 2026-11-16.1. Draft versions count only on a staging or test database.
export async function pinnedVersion(db,email){
  if(!await hasPeople(db)||!await hasVersions(db))return null;
  const cached=manifests.get(db);
  const {rows:[row]}=await db.query(`SELECT pin.version,pin.status,v.manifest_sha256,
      CASE WHEN v.manifest_sha256=$2 AND v.version=$3 THEN NULL ELSE v.manifest END AS manifest
    FROM (${currentPin}) pin JOIN orientation.course_versions v ON v.version=pin.version`,[email,cached?.hash,cached?.version]);
  if(!row)return null;
  if(row.status==='draft'&&!await disposableDatabase(db))return null;
  if(row.manifest)manifests.set(db,{version:row.version,hash:row.manifest_sha256,manifest:row.manifest});
  return {version:row.version,status:row.status,manifest:row.manifest??cached.manifest};
}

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
    return recordStep(client,email,pin.version,total,input,{
      pinned:true,passed,response,answer:step.kind==='quiz'?step.answer:undefined,explanation
    });
  });
}
