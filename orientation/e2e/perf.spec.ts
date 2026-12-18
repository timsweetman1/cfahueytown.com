import {test,expect} from '@playwright/test';
import {activate,resume} from './learner-helpers';

for(const stale of [false,true]){
 test(stale?'Resume renews stale clip authorization':'Resume uses one authorization for the reached clip only',async({page})=>{
  await activate(page);
  await expect(page.locator('video')).toHaveJSProperty('paused',false);
  const steps:number[]=[];
  await page.route('**/orientation/service/media?**kind=clip',async route=>{
   const query=new URL(route.request().url()).searchParams;
   steps.push(Number(query.get('step')));
   if(!stale||steps.length!==1)return route.continue();
   const response=await route.fetch();
   const data=await response.json();
   await route.fulfill({response,json:{...data,expires:new Date(0).toISOString()}});
  });
  await page.reload();
  await expect(page.locator('.resume-home button').first()).toBeVisible();
  await expect.poll(()=>steps.length).toBe(1);
  await expect(page.locator('video')).toHaveCount(0);
  await resume(page);
  await expect(page.locator('video')).toHaveJSProperty('paused',false);
  expect(steps).toEqual(stale?[0,0]:[0]);
  expect(await page.evaluate(()=>Object.values({...localStorage,...sessionStorage})
    .some(value=>value.includes('/staging/objects/')))).toBe(false);
 });
}
