import {devices,expect,test} from '@playwright/test';
import {activate,resume} from './learner-helpers';

const start='/orientation/start';
test.describe('iPhone home screen',()=>{
 const {defaultBrowserType,...iphone}=devices['iPhone 13'];
 test.use(iphone);

 test('invites open the film, and only Resume offers the shortcut once',async({page})=>{
  const hint=page.getByRole('region',{name:'Add to Home Screen'});
  await page.goto(start);
  await expect(page.getByRole('heading',{name:'Sign in to orientation'})).toBeVisible();
  await expect(hint).toHaveCount(0);
  const manifest=await page.locator('link[rel=manifest]').getAttribute('href');
  expect((await (await page.request.get(manifest!)).json()).start_url).toBe(start);
  await activate(page);
  await expect(page.locator('video')).toBeVisible();
  await expect(hint).toHaveCount(0);
  await page.goto(start);
  await expect(hint).toContainText('Tap Share');
  await expect(page.locator('video')).toHaveCount(0);
  await hint.getByRole('button',{name:'Dismiss'}).click();
  await expect(hint).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('heading',{name:'Welcome back'})).toBeVisible();
  await expect(hint).toHaveCount(0);
  await resume(page);
  await expect(page.locator('video')).toBeVisible();
  await expect(hint).toHaveCount(0);
  await page.goto(start);
  await expect(page.getByRole('heading',{name:'Welcome back'})).toBeVisible();
  await expect(hint).toHaveCount(0);
 });

 test('resuming without dismissal removes the hint before playback',async({page})=>{
  await activate(page);
  await page.goto(start);
  const hint=page.getByRole('region',{name:'Add to Home Screen'});
  await expect(hint).toBeVisible();
  await resume(page);
  await expect(page.locator('video')).toBeVisible();
  await expect(hint).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('heading',{name:'Welcome back'})).toBeVisible();
  await expect(hint).toHaveCount(0);
 });

 for(const mode of ['navigator','display-mode']){
  test(`standalone via ${mode} skips the hint`,async({page})=>{
   await page.addInitScript(mode=>{
    Object.defineProperty(navigator,'standalone',{value:mode==='navigator'});
    const match=window.matchMedia.bind(window);
    window.matchMedia=query=>match(query==='(display-mode: standalone)'&&mode==='display-mode'?'all':query);
   },mode);
   await activate(page);
   await page.goto(start);
   await expect(page.getByRole('heading',{name:'Welcome back'})).toBeVisible();
   await expect(page.getByRole('region',{name:'Add to Home Screen'})).toHaveCount(0);
  });
 }
});

test('Chrome install is offered on Resume only when available',async({page})=>{
 await activate(page);
 await page.goto(start);
 await expect(page.getByRole('heading',{name:'Welcome back'})).toBeVisible();
 const hint=page.getByRole('region',{name:'Add to Home Screen'});
 await expect(hint).toHaveCount(0);
 const offered=()=>page.evaluate(()=>window.dispatchEvent(Object.assign(
  new Event('beforeinstallprompt',{cancelable:true}),
  {prompt:async()=>{document.title='Install requested'}}
 )));
 expect(await offered()).toBe(false);
 await hint.getByRole('button',{name:'Install'}).click();
 await expect(page).toHaveTitle('Install requested');
 await expect(hint).toHaveCount(0);
});
