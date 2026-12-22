import {test,expect} from '@playwright/test';
import {login,sharedCard,get,shot} from './comms-helpers';
test('handoff receiver acknowledges persistently',async({page},info)=>{
 await login(page);const card=await sharedCard(page),marker='Synthetic handoff private '+info.project.name;
 await page.goto('/orientation/assignment?id='+card.id);await page.getByRole('button',{name:'Hand off',exact:true}).click();
 await page.getByLabel('Next trainer').selectOption({label:'Jo Trainer'});await page.getByLabel('Handoff note').fill(marker);await page.getByRole('button',{name:'Send handoff'}).click();
 await expect(page.getByText(marker,{exact:true})).toBeVisible();await login(page,'jo@example.invalid');await page.getByRole('link',{name:'Handoffs',exact:true}).click();
 const row=page.locator('.comms-list li').filter({hasText:marker});await expect(row.getByRole('button',{name:'Acknowledge',exact:true})).toBeVisible();
 if(info.project.name==='390')await shot(page,'handoff-390.png');
 await row.getByRole('button',{name:'Acknowledge',exact:true}).click();await expect(row.getByText('Acknowledged',{exact:true})).toBeVisible();
 await page.reload();await expect(page.locator('.comms-list li').filter({hasText:marker}).getByText('Acknowledged',{exact:true})).toBeVisible();
 await login(page,'maya@example.invalid');await page.goto('/orientation/thread?id='+card.id);await expect(page.getByRole('heading',{name:'With-trainee messages'})).toBeVisible();
 await expect(page.locator('body')).not.toContainText(marker);expect(JSON.stringify(await get(page,'thread?assignmentId='+card.id))).not.toContain(marker);
 expect((await page.request.get('/orientation/service/handoffs?assignmentId='+card.id)).status()).toBe(403);
});
