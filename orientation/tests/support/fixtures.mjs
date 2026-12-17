import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {handle} from '../../../api/orientation.js';
import {initialize} from '../../server/store.js';
import {migrate} from '../../server/migrate.js';
import {digest} from '../../server/values.js';
import {memoryDatabase,markDisposable} from './disposable.mjs';
import {freshPostgres} from './postgres.mjs';

// Synthetic course with the real course's shape: 42 slides in six modules,
// three questions per module and a final acknowledgment, 61 steps in all.
// No real course text is used anywhere in the tests.
export const courseVersion='2026-11-16.1';
const ends=[6,15,24,28,35,42];
export const slides=Array.from({length:42},(_,i)=>({id:'synthetic-'+(i+1),title:'Synthetic slide '+(i+1),
  display:['Synthetic display '+(i+1)],body:'Synthetic transcript '+(i+1)}));
export const assessment={
  modules:ends.map((_,m)=>({title:'Synthetic module '+(m+1),questions:[0,1,2].map(q=>({
    prompt:`Synthetic question ${m+1}.${q+1}`,choices:['First','Second','Third'],answer:(m+q)%3,explanation:'Synthetic explanation.'}))})),
  acknowledgments:['Synthetic acknowledgment one.','Synthetic acknowledgment two.'],
};
// Step kinds in course order, with the right answer for each quiz.
export const steps=(()=>{
  const out=[];
  assessment.modules.forEach((module,m)=>{
    for(let s=m?ends[m-1]:0;s<ends[m];s++)out.push({kind:'slide'});
    module.questions.forEach(q=>out.push({kind:'quiz',answer:q.answer}));
  });
  out.push({kind:'finish'});
  return out;
})();
export const finalStep=steps.length-1;

// Every table that existed at df4f00b. Migrations must leave their rows alone.
export const legacyTables=['accounts','sessions','limits','files','release','activity',
  'completion_alerts','invitation_emails','mail_delivery','recertifications'];

export const at=(day,minute=0)=>new Date(Date.UTC(2026,10,20+day,15,minute)).toISOString();
const response=step=>steps[step].kind==='quiz'?String(steps[step].answer)
  :steps[step].kind==='finish'?JSON.stringify(assessment.acknowledgments):'';
// Repeatable UUIDs, so two seeded databases hold identical rows and can be compared.
// Every one handed out is kept in seededIds, so a comparison can tell repeatable
// ids from ones the server generated.
export const seededIds=new Set();
export function repeatableIds(seed){
  let n=0;
  return ()=>{
    const h=createHash('sha256').update(seed+':'+n++).digest('hex');
    const id=`${h.slice(0,8)}-${h.slice(8,12)}-4${h.slice(13,16)}-a${h.slice(17,20)}-${h.slice(20,32)}`;
    seededIds.add(id);
    return id;
  };
}
// Passed rows for steps [from, to) under one activity key, a minute apart.
function attempts(id,email,version,from,to,day){
  return Array.from({length:to-from},(_,i)=>({email,version,request_id:id(),step:from+i,passed:true,
    response:response(from+i),at:at(day,i)}));
}

// A database shaped like production at df4f00b: the lazy setup only, then
// synthetic learners, cycles, receipts, alerts, invitations and the course.
export async function seedLegacy(db,{mail=false}={}){
  const id=repeatableIds('synthetic-seed');
  await db.query('INSERT INTO orientation.files VALUES ($1,$2),($3,$4)',
    ['course.json',Buffer.from(JSON.stringify(slides)),'assessment.json',Buffer.from(JSON.stringify(assessment))]);
  await db.query("INSERT INTO orientation.release(version,ready_at) VALUES ($1,'2026-11-16T12:00:00Z')",[courseVersion]);
  await db.query(`INSERT INTO orientation.accounts(email,manager,active,password_hash,invite_hash,invite_expires,created_at,display_name) VALUES
    ('owner@example.invalid',true,true,'synthetic-hash',NULL,NULL,'2026-11-01T10:00:00Z','Owner Example'),
    ('second.owner@example.invalid',true,true,'synthetic-hash',NULL,NULL,'2026-11-01T10:05:00Z','Second Owner'),
    ('maya@example.invalid',false,true,'synthetic-hash',NULL,NULL,'2026-11-18T10:00:00Z','Maya Example'),
    ('alex@example.invalid',false,true,'synthetic-hash',NULL,NULL,'2026-11-19T10:00:00Z','Alex Example'),
    ('jo@example.invalid',false,true,'synthetic-hash',NULL,NULL,'2026-11-19T11:00:00Z','Jo Example'),
    ('quiet@example.invalid',false,true,'synthetic-hash',NULL,NULL,'2026-11-19T12:00:00Z',NULL),
    ('staged@example.invalid',false,true,NULL,NULL,NULL,'2026-11-25T10:00:00Z','Staged Example'),
    ('invited@example.invalid',false,true,NULL,NULL,'2099-01-01T00:00:00Z','2026-11-26T10:00:00Z','Invited Example'),
    ('removed@example.invalid',false,false,NULL,NULL,NULL,'2026-11-10T10:00:00Z','Removed Example')`);
  const jo2=courseVersion+':'+id();
  const rows=[
    // Maya finished round 1, with one wrong answer along the way.
    ...attempts(id,'maya@example.invalid',courseVersion,0,61,1),
    {email:'maya@example.invalid',version:courseVersion,request_id:id(),step:6,passed:false,response:'9',at:at(1,6)},
    // Alex is mid-course on 2026-11-16.1.
    ...attempts(id,'alex@example.invalid',courseVersion,0,20,2),
    // Jo finished round 1 and is part-way through recertification round 2.
    ...attempts(id,'jo@example.invalid',courseVersion,0,61,3),
    ...attempts(id,'jo@example.invalid',jo2,0,12,6),
    // Quiet finished but has no completion alert. If schema.sql ever re-ran, its
    // backfill would create one.
    ...attempts(id,'quiet@example.invalid',courseVersion,0,61,4),
    // Imported history for an address that never had an account.
    ...attempts(id,'history.only@example.invalid',courseVersion,0,5,0),
  ];
  for(const r of rows)await db.query('INSERT INTO orientation.activity(email,version,request_id,step,passed,response,at) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [r.email,r.version,r.request_id,r.step,r.passed,r.response,r.at]);
  const receipt=email=>rows.find(r=>r.email===email&&r.version===courseVersion&&r.step===finalStep);
  await db.query(`INSERT INTO orientation.completion_alerts(id,email,version,completed_at,sent_at) VALUES
    ($1,'maya@example.invalid',$3,$4,'2026-11-21T16:30:00Z'),($2,'jo@example.invalid',$3,$5,NULL)`,
    [receipt('maya@example.invalid').request_id,receipt('jo@example.invalid').request_id,courseVersion,
      receipt('maya@example.invalid').at,receipt('jo@example.invalid').at]);
  await db.query(`INSERT INTO orientation.recertifications(email,course_version,cycle,activity_key,assigned_by,assigned_at)
    VALUES ('jo@example.invalid',$1,2,$2,'owner@example.invalid','2026-11-25T09:00:00Z')`,[courseVersion,jo2]);
  await db.query(`INSERT INTO orientation.invitation_emails(email,id,requested_at,sent_at) VALUES
    ('invited@example.invalid',$1,'2026-11-26T10:00:00Z',NULL),('maya@example.invalid',$2,'2026-11-18T10:00:00Z','2026-11-18T10:01:00Z')`,
    [id(),id()]);
  await db.query("INSERT INTO orientation.sessions VALUES ($1,'maya@example.invalid','2099-01-01T00:00:00Z'),($2,'alex@example.invalid','2026-11-01T00:00:00Z')",
    [digest('synthetic-session-1'),digest('synthetic-session-2')]);
  await db.query("INSERT INTO orientation.limits VALUES ($1,3,'2026-11-30T00:00:00Z')",[digest('ip:192.0.2.1')]);
  // Only where nothing dispatches invitations: this endpoint must never be called.
  if(mail)await db.query('INSERT INTO orientation.mail_delivery VALUES (true,$1,$2)',
    ['https://script.google.com/macros/s/'+'X'.repeat(40)+'/exec','0'.repeat(72)]);
  return {jo2};
}

// Row images of every legacy table. xmin and ctid change on any UPDATE, even one
// that writes the same values, so equality means no row was touched.
export async function snapshot(db){
  const out={};
  for(const table of legacyTables){
    out[table]=(await db.query(`SELECT xmin::text AS xmin,ctid::text AS ctid,to_jsonb(r)::text AS image
      FROM orientation.${table} r ORDER BY to_jsonb(r)::text`)).rows;
  }
  out.columns=(await db.query(`SELECT table_name,column_name,data_type,is_nullable,column_default
    FROM information_schema.columns WHERE table_schema='orientation' AND table_name=ANY($1) ORDER BY 1,2`,[legacyTables])).rows;
  out.indexes=(await db.query(`SELECT tablename,indexname,indexdef FROM pg_indexes
    WHERE schemaname='orientation' AND tablename=ANY($1) ORDER BY 1,2`,[legacyTables])).rows;
  return out;
}

// A marked, disposable database for each engine. Postgres 16 is used only
// where ORIENTATION_TEST_POSTGRES_URL points at a throwaway server.
export async function disposable(t,engine='pglite'){
  if(engine==='postgres')return (await freshPostgres(t)).pool;
  const db=await memoryDatabase();
  t.after(()=>db.close());
  await markDisposable(db);
  return db;
}
// df4f00b's lazy setup, synthetic data, then optionally this build's migrations.
export async function legacyDatabase(t,{engine,migrated=false,mail=false}={}){
  const db=await disposable(t,engine);
  await initialize(db);
  const seeded=await seedLegacy(db,{mail});
  if(migrated)await migrate(db);
  return {db,...seeded};
}

export const schemaFile=name=>readFile(new URL('../../server/'+name,import.meta.url),'utf8');

// Drives the real handler the way Vercel does, with a same-origin browser's headers.
const host='staging.example.invalid';
// `handler` defaults to this build's; the regression suite also passes df4f00b's.
// `store` is the private media store the handler signs clip links from (D5).
export async function call(db,op,{body,token,method=body===undefined?'GET':'POST',query={},headers={},handler=handle,store=null}={}){
  const sent={host,...headers};
  if(method==='POST'){sent.origin??='https://'+host;sent['content-type']??='application/json';}
  if(token)sent.cookie='__Host-hueytown-orientation='+token;
  const res={statusCode:200,headers:{},body:undefined,
    setHeader(key,value){this.headers[key.toLowerCase()]=value},
    status(code){this.statusCode=code;return this},
    json(data){this.body=JSON.parse(JSON.stringify(data));return this},
    end(bytes){this.bytes=bytes;return this}};
  await handler({method,query:{...query,op},headers:sent,body:body===undefined?undefined:JSON.stringify(body),
    socket:{remoteAddress:'192.0.2.1'}},res,async()=>db,async()=>store);
  return {status:res.statusCode,body:res.body,headers:res.headers,bytes:res.bytes};
}
export async function signIn(db,email){
  const token=randomBytes(32).toString('base64url');
  await db.query("INSERT INTO orientation.sessions VALUES ($1,$2,now()+interval '1 day')",[digest(token),email]);
  return token;
}
export const commandId=()=>randomUUID();
