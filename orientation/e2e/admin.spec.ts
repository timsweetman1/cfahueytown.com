import {test,expect} from '@playwright/test';
import {login} from './trainer-helpers';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {homedir} from 'node:os';
test('admin sections, export, and access boundaries',async({page},info)=>{
 await login(page,'owner@example.invalid');await page.goto('/orientation/admin');
 for(const name of ['Administration','Grants','Course releases','Template publishing','Audit export'])await expect(page.getByRole('heading',{name,exact:true})).toBeVisible();
 await expect(page.getByRole('region',{name:'Roster',exact:true})).toHaveCount(0);await expect(page.getByRole('button',{name:'+ Add people'})).toHaveCount(0);
 const download=page.waitForEvent('download');await page.getByRole('button',{name:'Download audit CSV'}).click();expect((await download).suggestedFilename()).toBe('orientation-audit.csv');
 if(info.project.name==='1366'){const root=join(homedir(),'Work/od1/evidence/d7c');await mkdir(root,{recursive:true});await page.screenshot({path:join(root,'admin-1366.png'),fullPage:true})}
 for(const who of ['alex','maya']){await login(page,who+'@example.invalid');await page.goto('/orientation/admin');await expect(page.getByRole('heading',{name:'Not found'})).toBeVisible()}
});
