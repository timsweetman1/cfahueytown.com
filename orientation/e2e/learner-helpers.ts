import {expect,type Page} from '@playwright/test';
import {mkdir} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {expectNoHorizontalOverflow} from './support/a11y';
export const evidence=join(homedir(),'Work/od1/evidence/d6b');
export const password='Synthetic password 123!';
export async function activate(page:Page,email='maya@example.invalid',withSound=false){
 const response=await page.request.post('/__e2e/setup?email='+encodeURIComponent(email));
 expect(response.ok()).toBe(true);
 const sink=await response.json();
 expect(sink.storedLink).toBe('/orientation/activate#invite=[redacted]');
 expect(sink.link).toMatch(/^\/orientation\/activate#invite=/);
 await page.goto(sink.link);
 await page.getByLabel('Email address').fill(email);
 await page.getByLabel('New password',{exact:true}).fill(password);
 await page.getByLabel('Confirm password').fill(password);
 await page.getByRole('button',{name:'Set password and open orientation'}).click();
 if(email==='riley@example.invalid'){await expect(page.getByRole('heading',{level:1})).toHaveText('Leader coverage');await page.getByRole('link',{name:'My orientation'}).click()}
 await expect(page.getByRole('heading',{level:1})).toHaveText('Welcome to Hueytown');
 await expect(page.locator('video')).toHaveCount(0);
 if(withSound){
  await expect(page.getByRole('heading',{level:1})).toBeFocused();
  await expect(page.getByRole('navigation',{name:'Orientation account'}).getByRole('link',{name:'Messages'})).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await expect(page.getByRole('button',{name:'Start with sound'})).toBeInViewport({ratio:1});
  await shot(page,'welcome',String(page.viewportSize()!.width));
 }
 await page.getByRole('button',{name:withSound?'Start with sound':'Watch quietly with captions',exact:true}).click();
 await expect(page.getByRole('heading',{level:1})).toHaveText('Synthetic opening film');
 await expect(page.getByRole('button',{name:'Resume',exact:true})).toHaveCount(0);
}
export async function resume(page:Page){
 await expect(page.getByRole('button',{name:'Resume',exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Resume',exact:true}).click();
}
export async function shot(page:Page,name:string,width:string){
 await mkdir(evidence,{recursive:true});
 await page.screenshot({path:`${evidence}/${name}-${width}.png`,fullPage:true});
}
