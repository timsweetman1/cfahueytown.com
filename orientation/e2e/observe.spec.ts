import {test,expect} from '@playwright/test';
import {login,cards,assignment,headers,shot} from './trainer-helpers';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {homedir} from 'node:os';
import {post} from './comms-helpers';

test('D02: unstaffing offline rejects the queued level without a stale unlock or replay',async({page,context,browser})=>{
 await login(page,'jo@example.invalid');
 const [card]=await cards(page);
 const before=await assignment(page,card.id);
 const personId=before.staff.find((s:any)=>s.name==='Jo Trainer').id;
 const step=before.sections.flatMap((s:any)=>s.steps).find((s:any)=>s.level!==3);
 expect(step).toBeTruthy();
 const leader=await browser.newPage();
 const staffing={assignmentId:card.id,personId};
 const queue=()=>page.evaluate(()=>JSON.parse(sessionStorage.getItem('orientation-training-queue')||'{"queue":[]}').queue);
 try{
  await login(leader,'riley@example.invalid');
  await page.goto('/orientation/assignment?id='+card.id);
  await page.getByLabel('Practice step').selectOption(step.key);
  const status=page.locator('.observation').getByRole('status');
  const selected=page.locator('.step-list [aria-current="step"]');
  await context.setOffline(true);
  await page.getByRole('button',{name:'3 On their own',exact:true}).click();
  await expect(status).toHaveText('Waiting for connection');
  expect(await queue()).toMatchObject([{assignmentId:card.id,step:step.key,level:3}]);
  await post(leader,'assign',{...staffing,action:'unstaff',reason:'Synthetic shift change'});
  const replay=page.waitForResponse(r=>r.url().endsWith('/service/observe'));
  await context.setOffline(false);
  expect((await replay).status()).toBe(404);
  await expect(status).toHaveText('Assignment not found.');
  await expect(selected.locator('.dot.level-'+(step.level||0))).toBeVisible();
  await expect(selected.locator('.level-3')).toHaveCount(0);
  await expect(page.locator('.undo')).toHaveCount(0);
  expect(await queue()).toEqual([]);
  await page.reload();
  await expect(page.getByRole('heading',{name:'Not found',exact:true})).toBeVisible();
  await expect(page.getByLabel('Practice step')).toHaveCount(0);
  expect(await queue()).toEqual([]);
  const after=await assignment(leader,card.id);
  expect(after.observations).toEqual(before.observations);
  expect(after.ready).toBe(false);
  expect(after.approved).toBeNull();
 }finally{
  await context.setOffline(false);
  await post(leader,'assign',{...staffing,action:'staff'});
  await leader.close();
 }
});

test('double tap, correction Undo, and offline replay retain exactly one row per command',async({page,context},info)=>{
 await login(page);const [card]=await cards(page);let a=await assignment(page,card.id);const step=a.sections[0].steps[0];
 // A prior level makes Undo an unambiguous restoration, with no invented evidence.
 await page.request.post('/orientation/service/observe',{headers,data:{commandId:crypto.randomUUID(),assignmentId:card.id,step:step.key,level:1}});
 a=await assignment(page,card.id);const before=a.observations.length;
 await page.goto('/orientation/assignment?id='+card.id);
 await page.getByRole('button',{name:'3 On their own',exact:true}).dblclick();
 await expect(page.locator('.undo')).toBeVisible();
 await expect.poll(async()=>(await assignment(page,card.id)).observations.length).toBe(before+1);
 await expect(page.locator('.dot.level-3').first()).toBeVisible();
 if(info.project.name==='390')await shot(page,'observe',info.project.name);
 const saved=(await assignment(page,card.id)).observations[0];
 await page.getByRole('button',{name:'Undo',exact:true}).click();
 await expect.poll(async()=>(await assignment(page,card.id)).observations.length).toBe(before+2);
 a=await assignment(page,card.id);expect(a.observations.find((o:any)=>o.id===saved.id).corrected).toBe(true);
 expect(a.observations[0].corrects).toBe(saved.id);expect(a.observations[0].level).toBeNull();
 expect(a.observations[0].retracted).toBe(true);
 await expect(page.locator('.dot.level-1').first()).toBeVisible();
 await page.waitForTimeout(650);await context.setOffline(true);
 await page.getByRole('button',{name:'2 With help',exact:true}).click();
 await expect(page.locator('.observation').getByRole('status')).toHaveText('Waiting for connection');
 const queued=await page.evaluate(()=>JSON.parse(sessionStorage.getItem('orientation-training-queue')!).queue);
 expect(queued).toHaveLength(1);
 await context.setOffline(false);
 await expect(page.locator('.observation').getByRole('status')).toHaveText('Saved');
 await expect.poll(async()=>(await assignment(page,card.id)).observations.length).toBe(before+3);
 await expect(page.locator('.dot.level-2').first()).toBeVisible();
 await page.evaluate(()=>window.dispatchEvent(new Event('online')));
 expect((await assignment(page,card.id)).observations.length).toBe(before+3);
 await page.getByRole('button',{name:'Sign out',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Sign in to orientation'})).toBeVisible();
 expect(await page.evaluate(()=>sessionStorage.getItem('orientation-training-queue'))).toBeNull();
});

test('Undo of a first tap returns a fresh step to not seen and keeps the audit history',async({page},info)=>{
 await login(page);const [card]=await cards(page),a=await assignment(page,card.id);
 const step=a.sections.flatMap((s:any)=>s.steps).find((s:any)=>s.level===null);
 expect(step).toBeTruthy();
 await page.goto('/orientation/assignment?id='+card.id);
 await page.getByLabel('Practice step').selectOption(step.key);
 await page.getByRole('button',{name:'3 On their own',exact:true}).click();
 await expect(page.getByRole('button',{name:'Undo',exact:true})).toBeVisible();
 const saved=(await assignment(page,card.id)).observations.find((o:any)=>o.step===step.key);
 await page.getByRole('button',{name:'Undo',exact:true}).click();
 const row=page.locator('.step-list li').filter({has:page.getByRole('button',{name:step.title})});
 await expect(row.locator('.dot.level-0')).toHaveAttribute('aria-label',step.title+': Not yet seen');
 await expect(page.locator('.observation').getByRole('status')).toHaveText('Saved');
 const after=await assignment(page,card.id);
 expect(after.observations.find((o:any)=>o.id===saved.id).corrected).toBe(true);
 expect(after.observations.find((o:any)=>o.corrects===saved.id)).toMatchObject({level:null,levelName:null,retracted:true});
 expect(after.sections.flatMap((s:any)=>s.steps).find((s:any)=>s.key===step.key)).toMatchObject({level:null,status:'awaiting'});
 if(info.project.name==='390'){
  const root=join(homedir(),'Work/od1/evidence/d7u');await mkdir(root,{recursive:true});
  await page.screenshot({path:join(root,'undo-390.png'),fullPage:true});
 }
});

test('a lost response survives reload, retries the same command, and the Undo toast expires',async({page})=>{
 await login(page);const [card]=await cards(page),a=await assignment(page,card.id),step=a.sections[0].steps[0];
 await page.goto('/orientation/assignment?id='+card.id);
 let lost=true;
 await page.route('**/orientation/service/observe',async route=>{
  if(lost){lost=false;await route.fetch();await route.abort('failed')}else await route.continue();
 });
 await page.getByRole('button',{name:'2 With help',exact:true}).click();
 await expect(page.locator('.observation').getByRole('status')).toHaveText('Waiting for connection');
 const pending=await page.evaluate(()=>JSON.parse(sessionStorage.getItem('orientation-training-queue')!).queue[0]);
 expect(pending.commandId).toMatch(/^[a-f0-9-]{36}$/);
 expect((await assignment(page,card.id)).observations.length).toBe(a.observations.length+1);
 await page.reload();
 await expect(page.locator('.observation').getByRole('status')).toHaveText('Saved');
 expect((await assignment(page,card.id)).observations.length).toBe(a.observations.length+1);
 await expect(page.getByRole('button',{name:'Undo',exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:'Undo',exact:true})).toHaveCount(0,{timeout:6500});
});
