import {test,expect} from '@playwright/test';
import {login,cards,assignment,headers,shot} from './trainer-helpers';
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
 expect(a.observations[0].corrects).toBe(saved.id);expect(a.observations[0].level).toBe(1);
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
