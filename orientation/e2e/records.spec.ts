import {test,expect} from '@playwright/test';
import {login,headers} from './trainer-helpers';

test('A03: uploaded CSV previews and rejections agree with the server and write nothing',async({page})=>{
  await login(page,'owner@example.invalid');
  await page.goto('/orientation/records');
  const roster=async()=>(await (await page.request.get('/orientation/service/roster')).json()).rows;
  const before=await roster();
  expect(before.length).toBeGreaterThan(0);
  await page.getByRole('button',{name:'+ Add people'}).click();
  await page.getByRole('button',{name:'Import CSV'}).click();
  const dialog=page.getByRole('dialog');
  const bulk=['email',...Array.from({length:500},(_,i)=>'bulk'+i+'@example.invalid')].join('\n');
  const exact='email\nlimit@example.invalid'.padEnd(256*1024,' ');
  const cases:[string,string,number][]=[
    ['headers','\uFEFFlast_name,EMAIL,first_name\r\nLee,"TEST@example.invalid",Zoë\r\n\r\nDoe,maya@example.invalid,May\r\n',200],
    ['quoting','email,name\nquote@example.invalid,"Lee, ""Jo"""\n"more@example.invalid","two\nlines"\nmissing@example.invalid',200],
    ['limit-rows',bulk,200],['extra-row',bulk+'\nover@example.invalid',413],
    ['limit-bytes',exact,200],['extra-byte',exact.slice(0,-1)+'é',413],
    ['empty','',400],['blank','email\n\n',400],['extra-header','email,role\nbad@example.invalid,trainer',400],
    ['unclosed','email\ngood@example.invalid\n"bad@example.invalid',400],
    ['trailing','email\n"bad@example.invalid"x',400],
  ];
  for(const [name,csv,status] of cases){
    const server=await page.request.post('/orientation/service/people',{headers,data:{action:'preview',csv}});
    expect(server.status(),name).toBe(status);
    const {rows,error}=await server.json();
    const buffer=Buffer.from(csv);
    await dialog.getByLabel('Learner CSV').setInputFiles({name:name+'.csv',mimeType:'text/csv',buffer});
    const preview=dialog.getByRole('button',{name:'Preview CSV'});
    const list=dialog.getByRole('list',{name:'Import preview'});
    if(buffer.length>256*1024){
      await preview.click();
      await expect(dialog.getByRole('alert')).toHaveText('Choose a CSV file up to 256 KB.');
    }else{
      const response=page.waitForResponse(r=>r.url().endsWith('/service/people'));
      await preview.click();
      const actual=await response;
      expect(actual.status(),name).toBe(status);
      if(status===200){
        expect((await actual.json()).rows,name).toEqual(rows);
        const items=list.getByRole('listitem');
        await expect(items).toHaveCount(rows.length);
        const rendered=await items.evaluateAll(nodes=>nodes.map(n=>Array.from(n.children,c=>c.textContent)));
        expect(rendered,name).toEqual(rows.map((r:any)=>[
          'Row '+r.line+' · '+(r.status==='new'?'Ready to add':r.status),r.name||r.email||'Missing email',
          ...(r.name&&r.email?[r.email]:[]),...(r.reason?[r.reason]:[])
        ]));
        await dialog.getByRole('button',{name:'Choose another file'}).click();
        continue;
      }
      await expect(dialog.getByRole('alert')).toHaveText(error);
    }
    await expect(list).toHaveCount(0);
    await expect(dialog.getByRole('button',{name:/Import and email/})).toHaveCount(0);
  }
  expect(await roster()).toEqual(before);
});

test('A06: guests and every non-owner role are refused on records and owner pages',async({page})=>{
  for(const role of ['guest','maya','alex','jo','riley','admin','sam']){
    if(role!=='guest')await login(page,role+'@example.invalid');
    for(const path of ['records','owner']){
      await page.goto('/orientation/'+path);
      const name=role==='guest'?(path==='records'?'Sign in to learner records':'Sign in to manager home'):path==='records'?'Manager access required.':'Not found';
      await expect(page.getByRole('heading',{name,exact:true}),role+' '+path).toBeVisible();
      await expect(page.locator('body')).not.toContainText(/@example\.invalid|Stalled Synthetic Learner|Expired Synthetic Invite/);
      await expect(page.locator('[data-record],[data-count],.rec-learner')).toHaveCount(0);
      await expect(page.getByRole('button',{name:'+ Add people'})).toHaveCount(0);
    }
  }
});

test('review a mixed repeat assignment, skip a paused course and cancel without mail',async({page})=>{
  await login(page,'owner@example.invalid');
  const rows=['recent','original','paused'].map((key,i)=>({
    name:'Sample '+key,email:key+'@example.invalid',active:true,enrolled:true,manager:false,staged:false,
    cycle:1,cycleKey:'sample-'+key,pinned:i!==1,paused:key==='paused',progress:3,total:3,missedSteps:[2],retries:1,
    completed_at:'2026-06-01T12:00:00Z'
  }));
  const writes:string[]=[];
  await page.route('**/orientation/service/roster',route=>route.fulfill({json:{rows,total:3}}));
  page.on('request',r=>{if(r.method()==='POST'&&r.url().includes('/orientation/service/'))writes.push(r.url())});
  await page.goto('/orientation/records?status=complete');
  const paused=page.locator('.rec-learner').filter({hasText:'paused@example.invalid'});
  await expect(paused).toContainText('Repeat assignment unavailable while this course is paused.');
  await expect(paused.getByRole('checkbox')).toHaveCount(0);
  await page.getByRole('checkbox',{name:'Select all 2 eligible completions'}).check();
  await page.getByRole('button',{name:'Recertify (2)'}).click();
  const dialog=page.getByRole('dialog');
  await expect(dialog).toContainText('No email will be sent.');
  await expect(dialog).toContainText('recent@example.invalid');
  await expect(dialog).toContainText('original@example.invalid');
  await expect(dialog).not.toContainText('paused@example.invalid');
  await dialog.getByRole('button',{name:'Cancel'}).click();
  await expect(dialog).toHaveCount(0);
  expect(writes).toEqual([]);
});
