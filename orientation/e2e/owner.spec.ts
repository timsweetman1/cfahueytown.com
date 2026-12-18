import {test,expect} from '@playwright/test';
import {login} from './trainer-helpers';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {homedir} from 'node:os';
test('owner counts drill to exact records and recovery lists synthetic problems',async({page},info)=>{
 await login(page,'owner@example.invalid');await expect(page.getByRole('heading',{name:'Owner view',exact:true})).toBeVisible();
 const all=await (await page.request.get('/orientation/service/owner')).json();
 for(const key of Object.keys(all.counts)){
  await page.locator(`[data-count="${key}"]`).click();
  await expect(page.getByRole('heading',{name:all.labels[key],exact:true})).toBeVisible();
  await expect(page.locator('[data-record]')).toHaveCount(all.counts[key]);
  expect(await page.locator('[data-record]').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('data-record')))).toEqual(all.rows.filter((r:any)=>r.statuses.includes(key)).map((r:any)=>r.email));
 }
 await page.locator('[data-count="awaiting"]').click();await expect(page.getByRole('heading',{name:'Awaiting observer',exact:true})).toBeVisible();await expect(page.locator('[data-record]')).toHaveCount(all.counts.awaiting);
 const recovery=page.getByRole('region',{name:'Recovery'});await expect(recovery).toContainText('expired@example.invalid');await expect(recovery).toContainText('synthetic-failed-delivery');await expect(recovery).toContainText('People with no station assignment');
 if(info.project.name==='1366'){const root=join(homedir(),'Work/od1/evidence/d7c');await mkdir(root,{recursive:true});await page.screenshot({path:join(root,'owner-drill-1366.png'),fullPage:true})}
 await page.getByRole('link',{name:'Learner records · Add / CSV import'}).click();await expect(page.getByRole('button',{name:'+ Add people'})).toBeVisible();
 for(const who of ['alex','maya']){await login(page,who+'@example.invalid');await page.goto('/orientation/owner');await expect(page.getByRole('heading',{name:'Not found'})).toBeVisible()}
});
