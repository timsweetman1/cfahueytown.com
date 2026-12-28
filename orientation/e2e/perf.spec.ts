import {test,expect} from '@playwright/test';
import {activate,resume,password} from './learner-helpers';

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

test('Signing in on an already open page prepares the first lesson without autoplay',async({page})=>{
 await activate(page);
 const {user}=await (await page.request.get('/orientation/service/state')).json();
 await page.reload();
 await page.getByRole('button',{name:'Not you? Switch account',exact:true}).click();
 await page.getByLabel('Email address').fill(user.email);
 await page.getByLabel('Password',{exact:true}).fill(password);
 let grants=0;
 page.on('request',request=>{
  const target=new URL(request.url());
  if(target.pathname==='/orientation/service/media'&&target.searchParams.get('kind')==='clip')grants++;
 });
 await page.getByRole('button',{name:'Sign in',exact:true}).click();
 await expect(page.locator('.resume-home button').first()).toBeVisible();
 await expect.poll(()=>grants).toBe(1);
 await expect(page.locator('video')).toHaveCount(0);
 await page.getByRole('button',{name:'Watch quietly with captions'}).click();
 await expect(page.locator('video')).toHaveJSProperty('paused',false);
 expect(grants).toBe(1);
});
