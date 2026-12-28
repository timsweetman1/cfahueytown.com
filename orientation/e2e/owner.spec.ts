import {test,expect} from '@playwright/test';
import {login} from './trainer-helpers';
import {expectAccessible,expectNoHorizontalOverflow} from './support/a11y';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {homedir} from 'node:os';

test('manager counts drill to exact records and recovery explains pending setup',async({page},info)=>{
 await login(page,'owner@example.invalid');
 await expect(page.getByRole('heading',{name:'Manager home',exact:true})).toBeVisible();
 const all=await (await page.request.get('/orientation/service/owner')).json();
 for(const key of Object.keys(all.counts)){
  await page.locator(`[data-count="${key}"]`).click();
  await expect(page.getByRole('heading',{name:all.labels[key],exact:true})).toBeVisible();
  await expect(page.locator('[data-record]')).toHaveCount(all.counts[key]);
  expect(await page.locator('[data-record]').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('data-record')))).toEqual(all.rows.filter((r:any)=>r.statuses.includes(key)).map((r:any)=>r.email));
 }
 await page.locator('[data-count="awaiting"]').click();await expect(page.getByRole('heading',{name:'Awaiting observer',exact:true})).toBeVisible();await expect(page.locator('[data-record]')).toHaveCount(all.counts.awaiting);
 const recovery=page.getByRole('region',{name:'Recovery'});
 const expired=recovery.locator('details').filter({hasText:'Expired invites'});
 await expired.locator('summary').click();
 await expect(expired.getByRole('listitem').filter({hasText:'expired@example.invalid'})).toBeVisible();
 await expect(recovery.getByRole('link',{name:'Review expired links'})).toHaveAttribute('href','/orientation/records?status=expired');
 await expect(recovery.getByRole('link',{name:'Review pending setup'})).toHaveAttribute('href','/orientation/records?status=invited');
 await expect(recovery).toContainText('People with no station assignment');
 // A staging mail sink must never be presented as an assertion of real delivery.
 expect(all.recovery.failed.some((r:any)=>r.job_id==='synthetic-failed-delivery')).toBe(true);
 await expect(recovery).not.toContainText(/synthetic-failed-delivery|sink deliveries/i);
 await expect(recovery).toContainText('don’t confirm arrival');
 if(info.project.name==='1366'){const root=join(homedir(),'Work/od1/evidence/d7c');await mkdir(root,{recursive:true});await page.screenshot({path:join(root,'owner-drill-1366.png'),fullPage:true})}
 await page.getByRole('link',{name:'Learner records',exact:true}).click();await expect(page.getByRole('button',{name:'+ Add people'})).toBeVisible();
 for(const who of ['alex','maya']){await login(page,who+'@example.invalid');await page.goto('/orientation/owner');await expect(page.getByRole('heading',{name:'Not found'})).toBeVisible()}
});

test('manager shortcuts open empty previews and recovery filters without writing',async({page},info)=>{
 if(info.project.name==='390')await page.setViewportSize({width:320,height:568});
 await login(page,'owner@example.invalid');
 const writes:string[]=[];
 page.on('request',r=>{if(r.method()==='POST'&&r.url().includes('/orientation/service/'))writes.push(r.url())});
 const home=page.getByRole('link',{name:'Manager home'});
 for(const [link,tab] of [['Add a learner','One learner'],['Import CSV','Import CSV']]){
  const launch=page.getByRole('link',{name:link,exact:true});
  await expect(launch).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await launch.press('Enter');
  const dialog=page.getByRole('dialog',{name:'Add people'});
  await expect(dialog.getByRole('button',{name:tab})).toHaveAttribute('aria-pressed','true');
  if(tab==='Import CSV')await expect(dialog.getByRole('button',{name:'Preview CSV'})).toBeDisabled();
  else await expect(dialog.getByLabel('Learner’s email')).toHaveValue('');
  await expectNoHorizontalOverflow(page);
  await expectAccessible(page);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button',{name:'+ Add people'})).toBeFocused();
  await home.click();
 }
 await page.getByRole('link',{name:/Review invitations/}).click();
 await expect(page.getByRole('combobox',{name:'Status'})).toHaveValue('expired');
 await expect(page.locator('.rec-people')).toContainText('expired@example.invalid');
 await expect(page.getByText('Use this link for existing passwords.',{exact:false})).toBeVisible();
 await expectNoHorizontalOverflow(page);
 await expectAccessible(page);
 await home.click();
 await page.getByRole('link',{name:/Check repeat progress/}).click();
 await expect(page.getByRole('combobox',{name:'Status'})).toHaveValue('recert');
 await expect(page.locator('.rec-people')).toContainText('stalled@example.invalid');
 await expect(page.locator('.rec-people')).not.toContainText('expired@example.invalid');
 await home.click();
 await page.getByRole('link',{name:'Plan recertification'}).click();
 await expect(page.getByRole('combobox',{name:'Status'})).toHaveValue('complete');
 expect(writes).toEqual([]);
});
