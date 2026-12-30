import {randomUUID} from 'node:crypto';
import {recheckOwner} from './access.js';
import {newHireVersion,pinNewHires} from './new-hires.js';
import {transaction} from './transaction.js';
import {digest,normalize,requireValue} from './values.js';

const maxRows=500, maxBytes=256*1024;
const stale='The import has changed. Preview the CSV again before importing.';
const notStaged='One or more selections are no longer staged. Refresh the roster and try again.';
const forbidden='Manager sign-in required.';

// One mailbox, never a recipient list, display address or spreadsheet expression.
export function validEmail(value){
  if(!value||value.length>254||/^[=+\-@]/.test(value))return false;
  const parts=value.split('@');
  if(parts.length!==2)return false;
  const [local,domain]=parts;
  if(local.length>64||!/^[a-z0-9_!#$%&'*+/=?^`{|}~-]+(?:\.[a-z0-9_!#$%&'*+/=?^`{|}~-]+)*$/.test(local))return false;
  const labels=domain.split('.');
  return labels.length>=2 && !/^\d+$/.test(labels.at(-1)) &&
    labels.every(v=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(v));
}
export function unsafeName(value){
  return /[\p{Cc}\p{Cf}\p{Cs}]/u.test(value)||/^[=+\-@]/.test(value.normalize('NFKC').trimStart());
}

// Keep physical line numbers even with quoted newlines. Broken quoting invalidates
// the file because the next record boundary would otherwise be ambiguous.
function records(csv){
  requireValue(typeof csv==='string',400,'Choose a CSV file.');
  requireValue(Buffer.byteLength(csv)<=maxBytes,413,'CSV files must be at most 256 KiB.');
  const text=csv.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n');
  const result=[];
  let line=1,start=1,fields=[],value='',state='plain';
  function endField(){
    fields.push(value);
    value='';state='plain';
  }
  function endRecord(){
    endField();
    if(fields.length>1||fields[0].trim()){
      requireValue(result.length<=maxRows,413,'Use at most 500 learners per CSV.');
      result.push({line:start,fields});
    }
    fields=[];start=++line;
  }
  for(let i=0;i<text.length;i++){
    const ch=text[i];
    if(state==='quoted'){
      if(ch==='"'){
        if(text[i+1]==='"'){value+='"';i++;}
        else state='closed';
      }else{
        if(ch==='\n')line++;
        value+=ch;
      }
    }else if(ch===',')endField();
    else if(ch==='\n')endRecord();
    else if(state==='closed'){
      requireValue(ch===' '||ch==='\t',400,'Unexpected text after a closing quote on line '+line+'.');
    }else if(ch==='"'){
      requireValue(value.trim()==='',400,'Unexpected quote on line '+line+'.');
      value='';state='quoted';
    }else value+=ch;
  }
  requireValue(state!=='quoted',400,'Unclosed CSV quote starting on line '+start+'.');
  endRecord();
  return result;
}

export function parsePeopleCsv(csv){
  const [header,...data]=records(csv);
  const columns=header?.fields.map(normalize)||[];
  requireValue(['email','email,name','email,first_name,last_name'].includes([...columns].sort().join(',')) &&
    columns.every(c=>!c.includes(',')),400,'Use email, email and name, or email with first_name and last_name. Remove all other columns.');
  requireValue(data.length>0,400,'Add at least one learner below the header.');
  const names=columns.includes('name')?['name']:['first_name','last_name'];
  const counts=new Map();
  const rows=data.map(({line,fields})=>{
    const get=column=>fields[columns.indexOf(column)]??'';
    const email=normalize(get('email'));
    const parts=names.map(get);
    const name=parts.map(s=>s.trim()).filter(Boolean).join(' ');
    const valid=validEmail(email);
    if(valid)counts.set(email,(counts.get(email)||0)+1);
    const unsafe=parts.some(unsafeName)||name.length>150;
    const reason=fields.length!==columns.length?'The number of fields differs from the header.':
      !valid?'Enter one valid email address.':unsafe?'Use a plain name up to 150 characters without formulas or control characters.':'';
    const displayEmail=unsafeName(email)?'':email.slice(0,254);
    return {line,email:valid?email:displayEmail,name:unsafe?'':name,status:reason?'invalid':'new',reason};
  });
  // Skip every occurrence, avoiding an arbitrary choice between conflicting names.
  for(const row of rows){
    if(row.status==='new'&&counts.get(row.email)>1){
      row.status='duplicate';row.reason='This address appears more than once in the CSV.';
    }
  }
  return rows;
}

// Use the same advisory keys as individual manage() calls. Lock a sorted set of
// hash keys in one round trip before taking any target row locks.
async function lockAddresses(client,emails){
  await client.query(
    'SELECT pg_advisory_xact_lock(k) FROM (SELECT DISTINCT hashtext(e) AS k FROM unnest($1::text[]) AS t(e) ORDER BY k) AS locks',
    [emails]);
}
async function review(client,actor,csv,rows,protectedEmail,committing){
  const emails=[...new Set(rows.map(r=>r.email).filter(validEmail))];
  if(committing)await lockAddresses(client,emails);
  const result=await client.query(
    'SELECT lower(btrim(email)) AS email,manager,active FROM orientation.accounts WHERE lower(btrim(email))=ANY($1::text[]) ORDER BY manager,active DESC'+(committing?' FOR SHARE':''),[emails]);
  const accounts=new Map(result.rows.map(a=>[a.email,a]));
  for(const row of rows){
    if(!row.email)continue;
    const account=accounts.get(row.email);
    if(account?.manager||protectedEmail(row.email)){
      row.status='protected';row.reason='Manager accounts cannot be imported.';
    }else if(row.status==='new'&&account){
      row.status=account.active?'existing':'inactive';
      row.reason=account.active?'Already on the roster. No changes.':'Access was removed. No changes.';
    }
  }
  return {rows,previewKey:digest(JSON.stringify([actor.email,csv,rows]))};
}

async function queue(client,selected,protectedEmail,alreadyLocked=false){
  requireValue(Array.isArray(selected)&&selected.length>0&&selected.length<=maxRows,400,'Select 1 to 500 staged learners.');
  const emails=Array.from(selected,normalize);
  requireValue(emails.every(validEmail)&&new Set(emails).size===emails.length,400,'Select each valid learner address only once.');
  requireValue(!emails.some(protectedEmail),403,'Manager addresses cannot be invited here.');
  if(!alreadyLocked)await lockAddresses(client,emails);
  // The worker sets the token hash only when it prepares an unsent email.
  // No reset, reactivation, invitation replacement or mail dispatch occurs here.
  const eligible=await client.query(
    "UPDATE orientation.accounts AS a SET invite_expires=now()+interval '7 days' "+
    'WHERE a.email=ANY($1::text[]) AND a.active AND NOT a.manager AND a.password_hash IS NULL '+
    'AND a.invite_hash IS NULL AND a.invite_expires IS NULL AND NOT EXISTS '+
    '(SELECT 1 FROM orientation.invitation_emails i WHERE i.email=a.email)',[emails]);
  requireValue(eligible.rowCount===emails.length,409,notStaged);
  const queued=await client.query(
    'INSERT INTO orientation.invitation_emails(email,id) SELECT * FROM unnest($1::text[],$2::uuid[]) ON CONFLICT DO NOTHING',
    [emails,emails.map(()=>randomUUID())]);
  requireValue(queued.rowCount===emails.length,409,notStaged);
  return {queued:queued.rowCount};
}

// The caller holds the same per-address locks used by roster and identity changes.
// A fresh account, its first setup email and its course assignment commit together.
export async function createNewLearners(client,fresh,protectedEmail,actorEmail,newHire){
  const inserted=await client.query(
    'INSERT INTO orientation.accounts(email,display_name) SELECT * FROM unnest($1::text[],$2::text[]) ON CONFLICT(email) DO NOTHING',
    [fresh.map(r=>r.email),fresh.map(r=>r.name||null)]);
  requireValue(inserted.rowCount===fresh.length,409,stale);
  const {queued}=await queue(client,fresh.map(r=>r.email),protectedEmail,true);
  await pinNewHires(client,fresh.map(r=>r.email),{version:newHire,actorEmail});
  return {created:inserted.rowCount,queued};
}

// `newHire` is the version brand-new imported accounts start on (new-hires.js).
export async function people(db,actor,input,config,{newHire=newHireVersion()}={}){
  requireValue(actor?.manager===true&&normalize(actor.email),403,forbidden);
  const action=input?.action;
  requireValue(['preview','import','invite'].includes(action),400,'Choose a people action.');
  if(action==='import'){
    requireValue(input.sendInvites===true,400,'Confirm sending setup emails before importing learners.');
    requireValue(typeof input.previewKey==='string'&&/^[a-f0-9]{64}$/.test(input.previewKey),409,stale);
  }
  const hashes=new Set(config.managers.map(m=>m.addressHash));
  const protectedEmail=email=>email===normalize(actor.email)||hashes.has(digest(email));
  const rows=action==='invite'?null:parsePeopleCsv(input.csv);
  return transaction(db,async client=>{
    await recheckOwner(client,actor);
    if(action==='invite')return queue(client,input.emails,protectedEmail);
    const preview=await review(client,actor,input.csv,rows,protectedEmail,action==='import');
    if(action==='preview')return preview;
    requireValue(input.previewKey===preview.previewKey,409,stale);
    const fresh=rows.filter(row=>row.status==='new');
    if(!fresh.length)return {created:0,queued:0};
    return createNewLearners(client,fresh,protectedEmail,actor.email,newHire);
  });
}
