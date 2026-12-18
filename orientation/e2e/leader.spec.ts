import {test,expect} from '@playwright/test';
import {login,headers} from './trainer-helpers';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {homedir} from 'node:os';
test('leader coverage decisions and trainer navigation',async({page},info)=>{
 await login(page,'riley@example.invalid');await expect(page.getByRole('heading',{name:'Leader coverage'})).toBeVisible();
 let data=await (await page.request.get('/orientation/service/coverage')).json();
 let card=data.assignments.find((a:any)=>a.person.name==='Casey Trainer');
 if(!card){
  const source=data.assignments[0],person=source.trainers.find((t:any)=>t.name==='Casey Trainer');
  expect((await page.request.post('/orientation/service/assign',{headers,data:{commandId:crypto.randomUUID(),action:'create',personId:person.id,station:source.station.id}})).ok()).toBe(true);
  data=await (await page.request.get('/orientation/service/coverage')).json();card=data.assignments.find((a:any)=>a.person.name==='Casey Trainer');
 }
 for(const step of card.steps)expect((await page.request.post('/orientation/service/observe',{headers,data:{commandId:crypto.randomUUID(),assignmentId:card.id,step:step.key,level:3}})).ok()).toBe(true);
 await page.reload();const item=page.locator(`[data-assignment="${card.id}"]`);
 await item.getByLabel('Decision date').fill('2026-12-17');await item.getByLabel('Reason',{exact:true}).fill('Synthetic readiness review');
 await item.getByRole('button',{name:'Sign off',exact:true}).click();await expect(item.getByText('Signed off',{exact:true})).toBeVisible();
 const approved=await (await page.request.get('/orientation/service/assignment?id='+card.id)).json();
 expect(approved.assignment.approvals.find((a:any)=>!a.reopenedAt).reason).toBe('2026-12-17: Synthetic readiness review');
 await expect(item.getByRole('button',{name:'Reopen',exact:true})).toBeDisabled();
 await item.getByLabel('Reason',{exact:true}).fill('Synthetic repeat requested');await item.getByRole('button',{name:'Reopen',exact:true}).click();
 await expect(item.getByRole('button',{name:'Sign off',exact:true})).toBeVisible();
 if(info.project.name==='390'){const root=join(homedir(),'Work/od1/evidence/d7c');await mkdir(root,{recursive:true});await page.screenshot({path:join(root,'coverage-390.png'),fullPage:true})}
 await login(page);await expect(page.getByRole('link',{name:'Coverage',exact:true})).toHaveCount(0);
 await page.goto('/orientation/coverage');await expect(page.getByRole('heading',{name:'Not found'})).toBeVisible();
});
