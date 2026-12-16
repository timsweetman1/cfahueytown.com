import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {parsePeopleCsv,people} from '../server/people.js';
import {digest} from '../server/accounts.js';
import {invitationMail} from '../server/alerts.js';

const manager={email:'manager@example.invalid',manager:true};
const config={managers:[{addressHash:digest('reserved@example.invalid')}]};
const addresses=n=>Array.from({length:n},(_,i)=>'person'+i+'@example.invalid');
const csvOf=n=>['email',...addresses(n)].join('\n');

test('quoted fields, BOM, CRLF, first and last names, and physical line numbers',()=>{
  const data=parsePeopleCsv('\uFEFFemail,name\r\n" SUE@example.invalid ","Lee, ""Sue"""\r\n\r\na@example.invalid,Aléx\r\n');
  assert.deepEqual(data[0],{line:2,email:'sue@example.invalid',name:'Lee, "Sue"',status:'new',reason:''});
  assert.equal(data[1].line,4);
  assert.equal(data[1].name,'Aléx');
  const [first,bad,last]=parsePeopleCsv('First_Name,Last_Name,Email\nAnn,Smith,a@example.invalid\n"two\nlines",B,b@example.invalid\nLee,C,c@example.invalid');
  assert.equal(first.name,'Ann Smith');
  assert.equal(bad.status,'invalid');
  assert.equal(last.line,5);
  assert.equal(parsePeopleCsv('EMAIL\nnew+hire@example.invalid')[0].name,'');
});

test('ambiguous headers, extra roles and malformed CSV are rejected',()=>{
  for(const header of ['manager,email','email,password','email,email','email,','name','"email,name"','email,first_name','email,name,active','email,role','email,name,name']){
    assert.throws(()=>parsePeopleCsv(header+'\na@example.invalid,b'),{status:400});
  }
  for(const csv of ['',null,{},'email','email\n"x@example.invalid','email\nab"@example.invalid','email\n"abc@example.invalid"more']){
    assert.throws(()=>parsePeopleCsv(csv),{status:400});
  }
  for(const malformed of ['x@example.invalid,y,z','x@example.invalid',',A','x@example.invalid;bad@example.invalid,A','"x@example.invalid,y@example.invalid",A']){
    assert.equal(parsePeopleCsv('email,name\n'+malformed)[0].status,'invalid');
  }
});

test('duplicates and unsafe names never become new rows',()=>{
  const rows=parsePeopleCsv('email,name\nnew@example.invalid,First\n NEW@Example.invalid ,Second');
  assert.deepEqual(rows.map(row=>row.status),['duplicate','duplicate']);
  for(const value of ['=2+2','  @command','+sum','\t-command','＝1','\u200B=X','abc\u0000def','Z'.repeat(151)]){
    const [row]=parsePeopleCsv('first_name,last_name,email\nAlice,'+value+',new@example.invalid');
    assert.equal(row.status,'invalid');
    assert.equal(row.name,'');
  }
  for(const email of ['bad','xx@@a.b','..a@b.c','a..b@c.d','a@.b','a@x..com','a@example.com;','b@-domain.com','a@x.test/','a@x','a b@x.test','+formula@x.test','a@x.test<b>']){
    assert.equal(parsePeopleCsv('email\n'+email)[0].status,'invalid');
  }
});

test('500 rows and 256 KiB are inclusive limits, measured in UTF-8 bytes',()=>{
  assert.equal(parsePeopleCsv(csvOf(500)).length,500);
  assert.throws(()=>parsePeopleCsv(csvOf(501)),{status:413});
  const exact='email\na@example.invalid'.padEnd(256*1024,' ');
  assert.equal(parsePeopleCsv(exact).length,1);
  assert.throws(()=>parsePeopleCsv(exact.slice(0,-1)+'é'),{status:413});
});

test('non-managers, unconfirmed imports and unknown actions fail before connecting',async()=>{
  const db={connect(){assert.fail('Unexpected database connection');}};
  for(const actor of [null,{}, {manager:false,email:manager.email}, {manager:'true',email:manager.email}]){
    for(const action of ['preview','import','invite'])await assert.rejects(people(db,actor,{action},config),{status:403});
  }
  for(const sendInvites of [false,undefined,1,'true']){
    await assert.rejects(people(db,manager,{action:'import',csv:csvOf(1),sendInvites},config),{status:400});
  }
  await assert.rejects(people(db,manager,{action:'reset'},config),{status:400});
});

test('revoked manager cannot read account previews or mutate learner state',async()=>{
  const calls=[];
  const db={connect:async()=>({
    async query(sql,params){
      calls.push(sql);
      if(sql.startsWith('SELECT')){
        assert.match(sql,/active AND manager FOR SHARE/);
        assert.deepEqual(params,[manager.email]);
      }else assert(['BEGIN','ROLLBACK'].includes(sql));
      return {rowCount:0,rows:[]};
    },
    release(){calls.push('released');}
  })};
  for(const action of ['preview','import','invite']){
    calls.length=0;
    await assert.rejects(people(db,manager,{action,csv:csvOf(1),emails:addresses(1),sendInvites:true,previewKey:'a'.repeat(64)},config),{status:403});
    assert.equal(calls.length,4);
    assert.deepEqual(calls.slice(-2),['ROLLBACK','released']);
  }
});

// Optional, dev-only PostgreSQL in memory. No database URL, real users or mail transport.
// Install @electric-sql/pglite in the test environment for the SQL integration cases.
const {PGlite}=await import('@electric-sql/pglite').catch(error=>{
  if(error.code==='ERR_MODULE_NOT_FOUND'&&error.message.includes("package '@electric-sql/pglite'"))return {};
  throw error;
});
test('manager import and staged invitations in isolated PostgreSQL',{
  skip:PGlite?false:'Requires @electric-sql/pglite for the in-memory SQL tests'
},async t=>{
  const pg=new PGlite();
  t.after(async()=>pg.close());
  const schema=await readFile(new URL('../server/schema.sql',import.meta.url),'utf8');
  await pg.exec(schema);
  await pg.exec(await readFile(new URL('../server/cycles.sql',import.meta.url),'utf8'));
  await pg.exec("INSERT INTO orientation.accounts(email,manager,active,password_hash,display_name) VALUES "+
    "('manager@example.invalid',true,true,'saved','Manager'),('other@example.invalid',true,true,null,'Other'),"+
    "('former@example.invalid',true,false,null,'Former'),('removed@example.invalid',false,false,null,'Removed'),"+
    "('old@example.invalid',false,true,'existing','Do not change'),('stage@example.invalid',false,true,null,'Staged')");
  const db={connect:async()=>({async query(sql,args){
    const result=await pg.query(sql,args);
    return {...result,rowCount:result.affectedRows||result.rows.length};
  },release(){}})};
  const run=(input,actor=manager)=>people(db,actor,input,config);
  const preview=csv=>run({action:'preview',csv});
  const commit=(csv,previewKey)=>run({action:'import',csv,previewKey,sendInvites:true});
  const invite=emails=>run({action:'invite',emails});
  const state=async()=>({
    accounts:(await pg.query('SELECT * FROM orientation.accounts ORDER BY email')).rows,
    jobs:(await pg.query('SELECT * FROM orientation.invitation_emails ORDER BY email')).rows
  });

  await t.test('current manager access must still exist at transaction time',async()=>{
    for(const email of ['former@example.invalid','old@example.invalid','missing@example.invalid']){
      const actor={manager:true,email};
      await assert.rejects(run({action:'preview',csv:csvOf(1)},actor),{status:403});
      await assert.rejects(run({action:'invite',emails:['stage@example.invalid']},actor),{status:403});
      await assert.rejects(run({action:'import',sendInvites:true,previewKey:'0'.repeat(64),csv:csvOf(1)},actor),{status:403});
    }
  });

  await t.test('read-only preview, actor-bound confirmation, queue only new rows, worker compatibility',async()=>{
    const before=await state();
    const csv=['email,name','New@example.invalid,"Lee, Alex"','new2@example.invalid,',
      'old@example.invalid,Overwrite','other@example.invalid,Manager','manager@example.invalid,Self',
      'RESERVED@EXAMPLE.INVALID,Reserved','removed@example.invalid,Restore',
      'one@example.invalid,Pat','ONE@example.invalid,Pat','not-email,Invalid','stage@example.invalid,Prior'].join('\n');
    const {rows,previewKey}=await preview(csv);
    assert.deepEqual(rows.map(r=>r.status),['new','new','existing','protected','protected','protected','inactive','duplicate','duplicate','invalid','existing']);
    assert.deepEqual(await state(),before);
    await assert.rejects(commit(csv+'\n',previewKey),{status:409});
    await assert.rejects(run({action:'import',csv,sendInvites:true,previewKey},{manager:true,email:'other@example.invalid'}),{status:409});
    assert.deepEqual(await state(),before);
    assert.deepEqual(await commit(csv,previewKey),{created:2,queued:2});
    const after=await state();
    assert.deepEqual(after.accounts.filter(a=>before.accounts.some(b=>b.email===a.email)),before.accounts);
    assert.deepEqual(new Set(after.jobs.map(j=>j.email)),new Set(['new@example.invalid','new2@example.invalid']));
    const fresh=after.accounts.filter(a=>a.email.startsWith('new'));
    assert.deepEqual(Object.fromEntries(fresh.map(a=>[a.email,a.display_name])),{'new@example.invalid':'Lee, Alex','new2@example.invalid':null});
    assert(fresh.every(a=>!a.manager&&a.active&&!a.password_hash&&!a.invite_hash&&a.invite_expires>Date.now()));
    assert(after.jobs.every(j=>!j.sent_at));
    await assert.rejects(commit(csv,previewKey),{status:409});
    assert.deepEqual(await commit(csv,(await preview(csv)).previewKey),{created:0,queued:0});
    assert.deepEqual(await state(),after);
    const {ids}=await invitationMail(await db.connect(),{action:'listInvitations'});
    assert.deepEqual(ids.sort(),after.jobs.map(j=>j.id).sort());
    const {invitation}=await invitationMail(db,{action:'prepareInvitation',id:ids[0]},'fictional-worker-test');
    assert.equal(invitation.email,after.jobs.find(j=>j.id===ids[0]).email);
    assert.equal(invitation.token.length,43);
  });

  await t.test('changed account state invalidates the entire import',async()=>{
    const csv='email\nstale@example.invalid\nothernew@example.invalid';
    const {previewKey}=await preview(csv);
    await pg.query("INSERT INTO orientation.accounts(email) VALUES ('stale@example.invalid')");
    const before=await state();
    await assert.rejects(commit(csv,previewKey),{status:409});
    assert.deepEqual(await state(),before);
  });

  await t.test('a queue failure rolls back every account, expiry and email',async()=>{
    await pg.exec("ALTER TABLE orientation.invitation_emails ADD CONSTRAINT test_failure CHECK (email<>'fail@example.invalid')");
    const csv='email\nok@example.invalid\nfail@example.invalid';
    const before=await state();
    await assert.rejects(commit(csv,(await preview(csv)).previewKey),{code:'23514'});
    assert.deepEqual(await state(),before);
    await pg.exec('ALTER TABLE orientation.invitation_emails DROP CONSTRAINT test_failure');
  });

  await t.test('only explicitly selected and still-staged accounts may be queued',async()=>{
    await pg.exec("INSERT INTO orientation.accounts(email,invite_hash,invite_expires) VALUES "+
      "('pending@example.invalid',null,null),('hash@example.invalid','saved',null),"+
      "('expiry@example.invalid',null,now()-interval '1 day'),('reserved@example.invalid',null,null)");
    await pg.exec("INSERT INTO orientation.invitation_emails(email,id,sent_at) VALUES ('pending@example.invalid',gen_random_uuid(),now())");
    const before=await state(),stage='stage@example.invalid';
    for(const emails of [undefined,[],[stage,stage.toUpperCase()],[null],['bad'],addresses(501)]){
      await assert.rejects(invite(emails),{status:400});
    }
    for(const name of ['missing','other','new','old','removed','pending','hash','expiry']){
      await assert.rejects(invite([stage,name+'@example.invalid']),{status:409});
    }
    await assert.rejects(invite([stage,'reserved@example.invalid']),{status:403});
    assert.deepEqual(await state(),before);
    assert.deepEqual(await invite([stage.toUpperCase()]),{queued:1});
    await assert.rejects(invite([stage]),{status:409});
    assert.equal((await state()).jobs.length,before.jobs.length+1);
  });

  await t.test('a full 500-person batch queues exactly 500 distinct setup jobs',async()=>{
    const csv=csvOf(500);
    const before=await state();
    assert.deepEqual(await commit(csv,(await preview(csv)).previewKey),{created:500,queued:500});
    const after=await state();
    assert.equal(after.accounts.length-before.accounts.length,500);
    assert.equal(after.jobs.length-before.jobs.length,500);
    assert.equal(new Set(after.jobs.map(j=>j.id)).size,after.jobs.length);
  });
});
