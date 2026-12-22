import {test} from 'node:test';
import assert from 'node:assert/strict';
import {isDeepStrictEqual} from 'node:util';
import {handle} from '../../api/orientation.js';
import * as alerts from '../server/alerts.js';
import {assessment,call,courseVersion,finalStep,legacyDatabase,legacyTables,repeatableIds,seededIds,signIn,steps} from './support/fixtures.mjs';
import {baselineSkip,loadBaseline} from './support/baseline.mjs';
import {postgresSkip} from './support/postgres.mjs';

// A01-A05 regression. Each owner workflow runs three times on identical synthetic
// databases: df4f00b's own handler, this build before `npm run db:migrate`, and this
// build after it, where owner access comes from the backfilled grant. Every response
// and every stored row in df4f00b's tables must match, accounting for the
// additive checkpoint fields below. Misses have their own one-attempt tests.

const owner='owner@example.invalid',second='second.owner@example.invalid',maya='maya@example.invalid',
  alex='alex@example.invalid',jo='jo@example.invalid',quiet='quiet@example.invalid';
// Synthetic stand-in for the mail worker's key, in the 72-character shape it has.
const workerKey='0123456789abcdef'.repeat(4)+'01234567';

const uuid=/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const instant=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}(?::?\d{2})?)$/;
// Values the server makes up during a run (now(), random ids, tokens, salts) differ
// on every run, so they become placeholders. Everything else must match exactly.
// A time made during the run keeps its distance from now, in whole hours, so an
// expiry that moves from 7 to 8 days still shows up as a difference.
// In a transcript a random id keeps a label by first appearance, so "the same job
// came back" still compares. Stored rows are compared as sorted sets, so there
// every random id is the same placeholder.
function normalizer(since,{labels=true}={}){
  const seen=new Map();
  const id=value=>{
    if(seededIds.has(value))return value;
    if(!labels)return '<id>';
    if(!seen.has(value))seen.set(value,`<id-${seen.size+1}>`);
    return seen.get(value);
  };
  const clean=value=>{
    if(Array.isArray(value))return value.map(clean);
    if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,clean(v)]));
    if(typeof value!=='string')return value;
    if(instant.test(value)&&Date.parse(value)>=since)return `<now+${Math.round((Date.parse(value)-since)/3600000)}h>`;
    if(/^[\w-]{43}$/.test(value))return '<token>';
    if(/^[0-9a-f]{32}\.[0-9a-f]{64}$/.test(value))return '<password hash>';
    if(!labels&&/^[0-9a-f]{64}$/.test(value))return '<hash>';
    return value.replace(uuid,id);
  };
  return clean;
}
async function storedRows(db,since){
  const clean=normalizer(since,{labels:false});
  const out={};
  for(const table of legacyTables){
    const {rows}=await db.query(`SELECT to_jsonb(r)::text AS image FROM orientation.${table} r`);
    out[table]=rows.map(r=>JSON.stringify(clean(JSON.parse(r.image)))).sort();
  }
  return out;
}

async function sides(t){
  const baseline=await loadBaseline(t);
  return [
    {name:'df4f00b',handler:baseline.handle,alerts:baseline.alerts,migrated:false},
    {name:'this build before db:migrate',handler:handle,alerts,migrated:false},
    {name:'this build after db:migrate',handler:handle,alerts,migrated:true},
  ];
}

async function run(t,side,engine,script){
  const {db,jo2}=await legacyDatabase(t,{engine,migrated:side.migrated});
  const since=Date.now()-60000;
  const clean=normalizer(since);
  const log=[],secrets=[];
  const send=(op,options={})=>call(db,op,{...options,handler:side.handler});
  const ask=async(label,op,options)=>{
    const r=await send(op,options);
    if(side.name==='df4f00b'&&r.status===200){
      // Extend the expected response from the old handler using the fixture's
      // answer key and sole historical miss (Maya, step 7 in her first cycle).
      if(op==='progress'&&steps[options.body.step].kind==='quiz')r.body.answer=steps[options.body.step].answer;
      if(op==='roster')for(const row of r.body.rows){
        row.total=steps.length;row.pinned=false;row.missedSteps=row.email===maya&&row.cycle===1?[7]:[];
      }
      if(op==='people'&&options.body.action==='history')for(const row of r.body.cycles){
        row.total=steps.length;row.missedSteps=options.body.email===maya&&row.cycle===1?[7]:[];
      }
    }
    log.push([label,r.status,clean(r.body)]);
    return r;
  };
  const note=(label,value)=>log.push([label,clean(value)]);
  // The mail worker's functions throw the same {status, message} the handler sends.
  const worker=async(label,fn,input)=>{
    try{
      const out=await side.alerts[fn](db,input,workerKey);
      // As the handler would send it: dates become ISO strings.
      log.push([label,200,clean(JSON.parse(JSON.stringify(out)))]);
      return out;
    }catch(error){
      if(!error.status)throw error;
      log.push([label,error.status,{error:error.message}]);
      return null;
    }
  };
  const tokens={};
  for(const email of [owner,second,maya,alex,jo,quiet])tokens[email]=await signIn(db,email);
  const count=async(sql,params)=>Number((await db.query(sql,params)).rows[0].n);
  // No mail endpoint is configured, so nothing may leave the process, and nothing
  // the server prints may carry an address or a token it handed out.
  const outbound=[],printed=[];
  const saved={fetch:globalThis.fetch,error:console.error,log:console.log,warn:console.warn};
  globalThis.fetch=async url=>{outbound.push(String(url));throw new Error('Network is disabled in tests.')};
  for(const key of ['error','log','warn'])console[key]=(...args)=>printed.push(args.map(String).join(' '));
  try{
    await script({db,jo2,send,ask,note,worker,tokens,count,secrets,ids:repeatableIds('regression'),
      rows:()=>storedRows(db,since)});
  }finally{
    globalThis.fetch=saved.fetch;
    Object.assign(console,{error:saved.error,log:saved.log,warn:saved.warn});
  }
  return {side,db,log,outbound,printed,secrets,rows:await storedRows(db,since)};
}

async function compare(t,script,engine){
  const runs=[];
  for(const side of await sides(t))runs.push(await run(t,side,engine,script));
  const [base,...others]=runs;
  for(const other of others){
    const name=other.side.name;
    base.log.forEach((entry,i)=>assert.deepEqual(other.log[i],entry,`${name} differs from df4f00b at "${entry[0]}"`));
    assert.equal(other.log.length,base.log.length,name+' ran a different number of steps');
    for(const table of legacyTables)assert.deepEqual(other.rows[table],base.rows[table],`${name}: orientation.${table} differs from df4f00b`);
  }
  for(const {side,db,outbound,printed,secrets} of runs){
    assert.deepEqual(outbound,[],side.name+' made an outbound request');
    for(const line of printed){
      assert.doesNotMatch(line,/@/,side.name+' printed an address');
      for(const secret of secrets)assert(!line.includes(secret),side.name+' printed a token');
    }
    if(side.migrated){
      // Accounts created during the run became people with an open login.
      const orphans=await db.query(`SELECT count(*)::int AS n FROM orientation.accounts a WHERE NOT EXISTS
        (SELECT 1 FROM orientation.logins l WHERE l.email=a.email AND l.valid_until IS NULL)`);
      assert.equal(orphans.rows[0].n,0);
    }
  }
  // Results looked up by label, for checks that the comparison is not vacuous.
  return label=>{
    const entry=base.log.find(e=>e[0]===label);
    assert(entry,'no step labelled '+label);
    return entry.slice(1);
  };
}

const tally=rows=>rows.reduce((out,row)=>({...out,[row.status]:(out[row.status]||0)+1}),{});
// Large previews are compared by their shape, the first and last row and the key.
const preview=r=>r.body?.rows?.length>20
  ?[r.status,{rows:r.body.rows.length,statuses:tally(r.body.rows),first:r.body.rows[0],last:r.body.rows.at(-1),previewKey:r.body.previewKey}]
  :[r.status,r.body];
const sorted=responses=>responses.map(r=>[r.status,r.body]).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
const signedIn=user=>user&&{email:user.email,manager:user.manager};

test('adding people one at a time and by CSV behaves exactly as at df4f00b (A01, A02, A03)',{skip:baselineSkip},async t=>{
  const result=await compare(t,async({ask,send,note,tokens,count,rows})=>{
    const o={token:tokens[owner]};
    // A01: add one person, double tap, refresh while saving. Nobody else sees the roster.
    const add={action:'invite',email:'Taylor@Example.Invalid',delivery:'email'};
    await ask('A01 add','manage',{...o,body:add});
    await ask('A01 double tap','manage',{...o,body:add});
    await ask('A01 refresh','roster',o);
    note('A01 one person and one invitation job',[
      await count("SELECT count(*) AS n FROM orientation.accounts WHERE email='taylor@example.invalid'"),
      await count("SELECT count(*) AS n FROM orientation.invitation_emails WHERE email='taylor@example.invalid'")]);
    await ask('A01 learner reads the roster','roster',{token:tokens[maya]});
    await ask('A01 guest reads the roster','roster');
    await ask('A01 learner adds someone','manage',{token:tokens[maya],body:{...add,email:'other@example.invalid'}});
    await ask('A01 a list of addresses','manage',{...o,body:{...add,email:'a@example.invalid, b@example.invalid'}});
    await ask('A01 an unknown action','manage',{...o,body:{...add,action:'promote'}});
    await ask('A01 a manager address','manage',{...o,body:{...add,email:second}});

    // A02: every row kind in one file. Preview, cancel and repeat, then confirm once.
    const mixed=['email,name','New.Person@Example.Invalid,New Person','dup@example.invalid,Dup One','DUP@Example.Invalid,Dup Two',
      'not-an-address,Bad Row','removed@example.invalid,Removed Again','maya@example.invalid,Maya Again',
      'owner@example.invalid,Owner Again','second.owner@example.invalid,Second Again','"comma@example.invalid","Smith, Jo"',
      'unicode@example.invalid,Zoë Ñandú','formula@example.invalid,=SUM(A1)','bidi@example.invalid,Ev\u202Eil',
      'staged@example.invalid,Staged Again','fresh@example.invalid,Fresh Person'].join('\n');
    const before=await rows();
    const first=await ask('A02 preview','people',{...o,body:{action:'preview',csv:mixed}});
    const again=await ask('A02 preview again after cancelling','people',{...o,body:{action:'preview',csv:mixed}});
    note('A02 previewing and cancelling changes nothing',isDeepStrictEqual(before,await rows()));
    note('A02 the same file gives the same preview key',first.body.previewKey===again.body.previewKey);
    const confirm={action:'import',csv:mixed,previewKey:first.body.previewKey,sendInvites:true};
    await ask('A02 confirm without consenting to email','people',{...o,body:{...confirm,sendInvites:false}});
    await ask('A02 learner confirms','people',{token:tokens[maya],body:confirm});
    await ask('A02 confirm','people',{...o,body:confirm});
    await ask('A02 accepted confirm resubmitted','people',{...o,body:confirm});
    await ask('A02 preview after importing','people',{...o,body:{action:'preview',csv:mixed}});
    note('A02 one account and one job per new person',[
      await count("SELECT count(*) AS n FROM orientation.accounts WHERE email IN ('new.person@example.invalid','comma@example.invalid','unicode@example.invalid','fresh@example.invalid')"),
      await count("SELECT count(*) AS n FROM orientation.invitation_emails WHERE email IN ('new.person@example.invalid','comma@example.invalid','unicode@example.invalid','fresh@example.invalid')"),
      await count("SELECT count(*) AS n FROM orientation.accounts WHERE email IN ('dup@example.invalid','formula@example.invalid','bidi@example.invalid')")]);
    await ask('A02 send a staged person their invitation','people',{...o,body:{action:'invite',emails:['staged@example.invalid']}});
    await ask('A02 send it twice','people',{...o,body:{action:'invite',emails:['staged@example.invalid']}});
    await ask('A02 send to a manager','people',{...o,body:{action:'invite',emails:[owner]}});
    await ask('A02 unknown people action','people',{...o,body:{action:'merge'}});
    await ask('A02 roster after importing','roster',o);

    // A03: headers, BOM, quoting, Unicode, blank rows and the size limits.
    const exact=(()=>{const head='email,name\nbig@example.invalid,';return head+'x'.repeat(256*1024-Buffer.byteLength(head))})();
    const files={
      'BOM, CRLF and name columns in any order':'\uFEFFlast_name,EMAIL,first_name\r\nDoe,"Bom@Example.Invalid",Jan\r\n\r\n"Lee","multi@example.invalid","Ann\r\nMarie"\r\n',
      'doubled quotes and a comma in a name':'email,name\n"quote@example.invalid","O""Neil, Pat"\n',
      'blank rows only':'email\n\n\n',
      'header only':'email,name\n',
      'an extra column':'email,name,phone\nx@example.invalid,X,1\n',
      'name and first_name together':'email,name,first_name\nx@example.invalid,X,Y\n',
      'an unclosed quote':'email,name\n"x@example.invalid,X\n',
      'text after a closing quote':'email,name\n"x@example.invalid"z,X\n',
      'rows with the wrong field count':'email,name\nx@example.invalid\ny@example.invalid,Y,Z\n',
      '500 rows':'email\n'+Array.from({length:500},(_,i)=>`bulk${i}@example.invalid`).join('\n'),
      '501 rows':'email\n'+Array.from({length:501},(_,i)=>`bulk${i}@example.invalid`).join('\n'),
      'exactly 256 KiB':exact,
      'one byte over 256 KiB':exact+'x',
    };
    for(const [label,csv] of Object.entries(files))note('A03 '+label,preview(await send('people',{...o,body:{action:'preview',csv}})));
    note('A03 a CSV that is not text',preview(await send('people',{...o,body:{action:'preview',csv:42}})));
    const structure=await rows();
    await ask('A03 import a malformed file','people',{...o,body:{action:'import',csv:files['an unclosed quote'],previewKey:'0'.repeat(64),sendInvites:true}});
    await ask('A03 import with a malformed key','people',{...o,body:{action:'import',csv:mixed,previewKey:'not-a-key',sendInvites:true}});
    note('A03 nothing is written for an invalid file',isDeepStrictEqual(structure,await rows()));
  });
  assert.deepEqual(result('A01 one person and one invitation job'),[[1,1]]);
  assert.equal(result('A01 learner reads the roster')[0],403);
  assert.deepEqual(result('A02 previewing and cancelling changes nothing'),[true]);
  assert.deepEqual(result('A02 confirm'),[200,{created:4,queued:4}]);
  assert.deepEqual(result('A02 one account and one job per new person'),[[4,4,0]]);
  assert.equal(result('A03 501 rows')[0][0],413);
  assert.equal(result('A03 one byte over 256 KiB')[0][0],413);
  assert.equal(result('A03 exactly 256 KiB')[0][0],200);
  assert.deepEqual(result('A03 nothing is written for an invalid file'),[true]);
});

test('a stale preview and a resubmitted import behave exactly as at df4f00b (A04)',{skip:baselineSkip},async t=>{
  const result=await compare(t,async({ask,note,tokens,count})=>{
    const o={token:tokens[owner]},other={token:tokens[second]};
    const csv='email,name\nlate@example.invalid,Late Person\nontime@example.invalid,On Time';
    const confirm=previewKey=>({action:'import',csv,previewKey,sendInvites:true});
    const first=await ask('A04 preview','people',{...o,body:{action:'preview',csv}});
    await ask('A04 another manager adds a proposed person','manage',{...other,body:{action:'invite',email:'late@example.invalid',delivery:'email'}});
    await ask('A04 stale confirm','people',{...o,body:confirm(first.body.previewKey)});
    const fresh=await ask('A04 refreshed preview','people',{...o,body:{action:'preview',csv}});
    await ask('A04 confirm','people',{...o,body:confirm(fresh.body.previewKey)});
    await ask('A04 accepted confirm resubmitted','people',{...o,body:confirm(fresh.body.previewKey)});
    note('A04 one account and one job each',[
      await count("SELECT count(*) AS n FROM orientation.accounts WHERE email IN ('late@example.invalid','ontime@example.invalid')"),
      await count("SELECT count(*) AS n FROM orientation.invitation_emails WHERE email IN ('late@example.invalid','ontime@example.invalid')")]);
    // A preview key is bound to the manager who previewed.
    const theirs=await ask('A04 the other manager previews','people',{...other,body:{action:'preview',csv:csv+'\nthird@example.invalid,Third'}});
    await ask('A04 confirm with the other manager\'s key','people',{...o,body:{action:'import',csv:csv+'\nthird@example.invalid,Third',
      previewKey:theirs.body.previewKey,sendInvites:true}});
  });
  assert.equal(result('A04 stale confirm')[0],409);
  assert.deepEqual(result('A04 confirm'),[200,{created:1,queued:1}]);
  assert.deepEqual(result('A04 one account and one job each'),[[2,2]]);
  assert.equal(result('A04 confirm with the other manager\'s key')[0],409);
});

test('invitations keep pending, failed, sent and activated apart exactly as at df4f00b (A05)',{skip:baselineSkip},async t=>{
  const result=await compare(t,async({db,send,ask,note,worker,tokens,secrets})=>{
    const o={token:tokens[owner]};
    const idOf=async email=>(await db.query('SELECT id FROM orientation.invitation_emails WHERE email=$1',[email])).rows[0]?.id;
    const invite=(label,email,action='invite')=>ask(label,'manage',{...o,body:{action,email,delivery:'email'}});
    const activate=(label,email,token)=>ask(label,'activate',{body:{email,token,password:'synthetic password 1'}});
    const prepare=async(label,id)=>{
      const out=await worker(label,'invitationMail',{action:'prepareInvitation',id});
      if(out?.invitation)secrets.push(out.invitation.token);
      return out?.invitation;
    };

    // A failed send, a retry and the delivery stay distinct from each other.
    await invite('A05 invite','casey@example.invalid');
    const casey=await idOf('casey@example.invalid');
    await worker('A05 the worker lists pending jobs','invitationMail',{action:'listInvitations'});
    const tried=await prepare('A05 the worker prepares a link',casey);
    // The send failed, so the worker never reports it sent.
    await worker('A05 still pending after a failed send','invitationMail',{action:'listInvitations'});
    await ask('A05 roster: requested, not sent','roster',o);
    const retried=await prepare('A05 the worker retries',casey);
    note('A05 a retry prepares the same link',retried.token===tried.token);
    await worker('A05 the worker reports it sent','invitationMail',{action:'invitationSent',id:casey});
    await worker('A05 the worker reports it sent again','invitationMail',{action:'invitationSent',id:casey});
    await worker('A05 nothing left to send','invitationMail',{action:'listInvitations'});
    await prepare('A05 a sent job is not prepared again',casey);
    await ask('A05 roster: sent, not activated','roster',o);
    const activated=await activate('A05 activate','casey@example.invalid',retried.token);
    const session=/^__Host-hueytown-orientation=([\w-]{43});/.exec(activated.headers['set-cookie']||'')?.[1];
    note('A05 activating signs the person in',Boolean(session));
    if(session)secrets.push(session);
    await activate('A05 a redeemed link','casey@example.invalid',retried.token);
    note('A05 signed in as',signedIn((await send('state',{token:session})).body.user));
    await ask('A05 roster: activated','roster',o);
    await ask('A05 sign in with the new password','login',{body:{email:'Casey@Example.Invalid',password:'synthetic password 1'}});
    await ask('A05 a wrong password','login',{body:{email:'casey@example.invalid',password:'synthetic password 2'}});

    // A resend replaces the job, and the earlier link stops working.
    await invite('A05 invite another person','riley@example.invalid');
    const oldId=await idOf('riley@example.invalid');
    const old=await prepare('A05 prepare the first link',oldId);
    await invite('A05 resend','riley@example.invalid','resend');
    const newId=await idOf('riley@example.invalid');
    note('A05 a resend replaces the job',newId!==oldId);
    await prepare('A05 the replaced job is not prepared',oldId);
    await activate('A05 a replaced link','riley@example.invalid',old.token);
    const replacement=await prepare('A05 prepare the new link',newId);
    note('A05 the new link differs',replacement.token!==old.token);

    // An expired link fails, and the job is no longer offered to the worker.
    await invite('A05 invite a third person','emery@example.invalid');
    const emeryId=await idOf('emery@example.invalid');
    const expiring=await prepare('A05 prepare a link that will expire',emeryId);
    await db.query("UPDATE orientation.accounts SET invite_expires=now()-interval '1 minute' WHERE email='emery@example.invalid'");
    await activate('A05 an expired link','emery@example.invalid',expiring.token);
    await worker('A05 the expired job is not listed','invitationMail',{action:'listInvitations'});
    await prepare('A05 the expired job is not prepared',emeryId);
    await ask('A05 roster: expired','roster',o);

    await activate('A05 a malformed link','casey@example.invalid','short');
    await worker('A05 the worker sends a malformed id','invitationMail',{action:'prepareInvitation',id:'not-an-id'});
    await worker('A05 the worker sends an unknown action','invitationMail',{action:'forget',id:casey});
    await ask('A05 the worker route without its key','alerts',{body:{action:'listInvitations'}});
    // The manual setup link and revoking access behave as before.
    await ask('A05 a manual reset link','manage',{...o,body:{action:'reset',email:quiet}});
    await ask('A05 revoke','manage',{...o,body:{action:'revoke',email:'riley@example.invalid'}});
    await activate('A05 a link after revoking','riley@example.invalid',replacement.token);
    await ask('A05 roster after revoking','roster',o);
  });
  assert.deepEqual(result('A05 a retry prepares the same link'),[true]);
  assert.equal(result('A05 activate')[0],200);
  assert.deepEqual(result('A05 activating signs the person in'),[true]);
  for(const label of ['A05 a redeemed link','A05 a replaced link','A05 an expired link','A05 a link after revoking'])
    assert.equal(result(label)[0],400,label);
  // Only the seed's own pending invitation is left; every job made in the run was sent or retired.
  const [status,{ids:left}]=result('A05 nothing left to send');
  assert.equal(status,200);
  assert.equal(left.length,1);
  assert(seededIds.has(left[0]),'only the seeded pending invitation remains');
  assert.equal(result('A05 the worker route without its key')[0],403);
});

test('correct answers, resume, receipts and completion alerts retain df4f00b behavior',{skip:baselineSkip},async t=>{
  const result=await compare(t,async({jo2,ask,send,note,worker,tokens,ids})=>{
    const a={token:tokens[alex]};
    const post=(label,body,token=a)=>ask(label,'progress',{...token,body});
    const start=(await ask('a learner part-way through opens the course','course',a)).body.initial;
    await post('skipping ahead',{step:start+1,id:ids(),cycleKey:courseVersion});
    await post('a stale round',{step:start,id:ids(),cycleKey:jo2});
    await post('a malformed request id',{step:start,id:'not-an-id',cycleKey:courseVersion});
    await post('a step past the end',{step:finalStep+1,id:ids(),cycleKey:courseVersion});
    await post('an earlier step',{step:0,id:ids(),cycleKey:courseVersion});
    let finish;
    for(let step=start;step<=finalStep;step++){
      const body={step,id:ids(),cycleKey:courseVersion};
      if(steps[step].kind==='quiz'){
        if(step===start)await post(`step ${step} with no answer`,body);
        body.answer=steps[step].answer;
      }
      if(steps[step].kind==='finish'){
        await post('finishing without every acknowledgment',{...body,agreed:[true]});
        body.agreed=assessment.acknowledgments.map(()=>true);
        finish=body;
      }
      await post(`step ${step}`,body);
      if(step===start){
        await post(`step ${step} retried`,body);
        await post(`step ${step} id reused for another step`,{...body,step:step+1});
      }
    }
    const done=await post('finishing retried',finish);
    await ask('the course after finishing','course',a);
    await worker('completion alerts to send','completionAlerts',{action:'list'});
    await worker('a completion alert is sent','completionAlerts',{action:'sent',id:done.body.signoff.receipt});
    await worker('a completion alert is sent again','completionAlerts',{action:'sent',id:done.body.signoff.receipt});
    await worker('an unknown completion alert','completionAlerts',{action:'sent',id:ids()});
    await worker('completion alerts left','completionAlerts',{action:'list'});

    const j={token:tokens[jo]};
    await ask('a learner in round 2 opens the course','course',j);
    await post('round 2 with the round 1 key',{step:12,id:ids(),cycleKey:courseVersion},j);
    await post('round 2 continues',{step:12,id:ids(),cycleKey:jo2},j);
    await ask('a finished learner opens the course','course',{token:tokens[maya]});
    await post('a finished learner steps back',{step:3,id:ids(),cycleKey:courseVersion},{token:tokens[maya]});
    await ask('progress without signing in','progress',{body:{step:0,id:ids(),cycleKey:courseVersion}});
    for(const email of [owner,maya])note('signed in as '+email,signedIn((await send('state',{token:tokens[email]})).body.user));
    await ask('state as a guest','state');
  });
  assert.equal(result('step 20 with no answer')[0],400);
  assert.equal(result('step 20')[1].answer,steps[20].answer);
  assert.equal(result('step 20 id reused for another step')[0],409);
  assert.equal(result('skipping ahead')[0],409);
  assert(result('finishing retried')[1].signoff.receipt);
  assert.deepEqual(result('a completion alert is sent'),[200,{ok:true}]);
  assert.equal(result('an unknown completion alert')[0],404);
  assert.deepEqual(result('round 2 continues'),[200,{next:13,passed:true,explanation:'',signoff:null}]);
});

test('roster, history and recertification behave exactly as at df4f00b',{skip:baselineSkip},async t=>{
  const result=await compare(t,async({ask,tokens})=>{
    const o={token:tokens[owner]};
    const history=email=>({action:'history',email});
    const recertify=people=>({action:'recertify',people});
    await ask('the roster','roster',o);
    await ask('history for a finished learner','people',{...o,body:history(maya)});
    await ask('history for a learner in round 2','people',{...o,body:history(jo)});
    await ask('history imported without an account','people',{...o,body:history('history.only@example.invalid')});
    await ask('history for an unknown address','people',{...o,body:history('nobody@example.invalid')});
    await ask('history for a manager','people',{...o,body:history(second)});
    await ask('history as a learner','people',{token:tokens[maya],body:history(jo)});
    await ask('recertifying a learner who has not finished','people',{...o,body:recertify([{email:alex,cycleKey:courseVersion}])});
    await ask('recertifying with a stale round','people',{...o,body:recertify([{email:jo,cycleKey:courseVersion}])});
    await ask('recertifying a manager','people',{...o,body:recertify([{email:second,cycleKey:courseVersion}])});
    await ask('recertifying nobody','people',{...o,body:recertify([])});
    const both=[{email:maya,cycleKey:courseVersion},{email:quiet,cycleKey:courseVersion}];
    await ask('recertifying two learners','people',{...o,body:recertify(both)});
    await ask('recertifying submitted twice','people',{...o,body:recertify(both)});
    await ask('round 2 for a recertified learner','course',{token:tokens[maya]});
    await ask('history after recertifying','people',{...o,body:history(maya)});
    await ask('the roster after recertifying','roster',o);
  });
  assert.deepEqual(result('recertifying two learners'),[200,{assigned:2}]);
  assert.equal(result('recertifying submitted twice')[0],409);
  assert.equal(result('history as a learner')[0],403);
});

test('on Postgres 16, concurrent imports, double taps and two managers behave exactly as at df4f00b (A01, A04)',{skip:baselineSkip||postgresSkip},async t=>{
  const result=await compare(t,async({send,note,tokens,count})=>{
    const o={token:tokens[owner]},other={token:tokens[second]};
    const csv='email,name\nrace.one@example.invalid,Race One\nrace.two@example.invalid,Race Two';
    const {body:{previewKey}}=await send('people',{...o,body:{action:'preview',csv}});
    const confirm={action:'import',csv,previewKey,sendInvites:true};
    note('A04 two confirms at once',sorted(await Promise.all([send('people',{...o,body:confirm}),send('people',{...o,body:confirm})])));
    const tap={action:'invite',email:'tap@example.invalid',delivery:'email'};
    note('A01 a double tap at once',sorted(await Promise.all([send('manage',{...o,body:tap}),send('manage',{...o,body:tap})])));
    const same={action:'invite',email:'same@example.invalid',delivery:'email'};
    note('A04 two managers add the same person at once',sorted(await Promise.all([send('manage',{...o,body:same}),send('manage',{...other,body:same})])));
    note('one account and one job each',[
      await count("SELECT count(*) AS n FROM orientation.accounts WHERE email IN ('race.one@example.invalid','race.two@example.invalid','tap@example.invalid','same@example.invalid')"),
      await count("SELECT count(*) AS n FROM orientation.invitation_emails WHERE email IN ('race.one@example.invalid','race.two@example.invalid','tap@example.invalid','same@example.invalid')")]);
  },'postgres');
  assert.deepEqual(result('one account and one job each'),[[4,4]]);
  assert.deepEqual(result('A04 two confirms at once')[0].map(([status])=>status),[200,409]);
});
