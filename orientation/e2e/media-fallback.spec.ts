import {test,expect} from '@playwright/test';
import {mkdir} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {activate} from './learner-helpers';
test('broken MP4 preserves readable transcript and Continue',async({page},info)=>{
 await page.route('**/staging/objects/**',r=>r.fulfill({contentType:'video/mp4',body:'Synthetic broken clip'}));
 await activate(page);
 await expect(page.getByRole('status')).toContainText('Video is unavailable');
 await expect(page.getByRole('region',{name:'Transcript'})).toContainText('Synthetic transcript for the opening film');
 const dir=join(homedir(),'Work/od1/evidence/d6c');await mkdir(dir,{recursive:true});
 await page.screenshot({path:join(dir,`fallback-${info.project.name}.png`),fullPage:true});
 await page.getByRole('button',{name:/^(Continue|Next clip)$/}).click();
 await expect(page.getByRole('heading',{level:1})).toHaveText('Synthetic lesson 1');
});
test('failed captions preserve transcript and progression',async({page})=>{
 await page.route('**/orientation/service/media?**kind=captions',r=>r.fulfill({status:503,body:'Synthetic failure'}));
 await activate(page);await expect(page.getByRole('status')).toContainText('Captions are unavailable');
 await expect(page.getByRole('region',{name:'Transcript'})).toContainText('Synthetic transcript for the opening film');
 await page.getByRole('button',{name:/^(Continue|Next clip)$/}).click();
 await expect(page.getByRole('heading',{level:1})).toHaveText('Synthetic lesson 1');
});
test('rapid switching unloads prior clips and ignores late transcripts',async({page})=>{
 const loaded=new Set<string>();page.on('request',r=>{if(r.url().includes('/staging/objects/'))loaded.add(new URL(r.url()).pathname)});
 let release!:()=>void,requested=false,settled=false;
 const delayed=new Promise<void>(resolve=>{release=resolve});
 await page.route('**/orientation/service/media?**kind=transcript',async r=>{
  if(new URL(r.request().url()).searchParams.get('step')!=='1'){await r.continue();return}
  requested=true;await delayed;
  await r.fulfill({contentType:'text/plain',body:'Synthetic transcript for lesson 1. Delayed response.'}).catch(()=>{});settled=true;
 });
 await activate(page);await expect(page.locator('video')).toHaveJSProperty('paused',false);
 await page.evaluate(()=>{(window as any).oldVideos=[document.querySelector('video')]});
 await page.getByRole('button',{name:/^(Continue|Next clip)$/}).click();
 await expect(page.locator('video')).toHaveJSProperty('paused',false);
 await expect.poll(()=>requested).toBe(true);
 await page.evaluate(()=>{(window as any).oldVideos.push(document.querySelector('video'))});
 await page.getByRole('button',{name:/^(Continue|Next clip)$/}).click();
 await expect(page.getByRole('region',{name:'Transcript'})).toContainText('Synthetic transcript for lesson 2');
 await expect(page.locator('video')).toHaveCount(1);await expect(page.locator('video')).toHaveJSProperty('paused',false);
 expect(await page.evaluate(()=>(window as any).oldVideos.every((v:HTMLVideoElement)=>v.paused&&!v.hasAttribute('src')&&v.readyState===0))).toBe(true);
 expect(loaded.size).toBe(3);release();await expect.poll(()=>settled).toBe(true);
 await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 await expect(page.getByRole('region',{name:'Transcript'})).not.toContainText('lesson 1');
});

test('a failed clip plus a missing transcript cannot save until usable content returns',async({page})=>{
 const saves:string[]=[];
 page.on('request',request=>{if(request.url().endsWith('/service/progress'))saves.push(request.postDataJSON().id)});
 let repair=false;
 await page.route('**/staging/objects/**',route=>route.abort());
 await page.route('**/orientation/service/media?**kind=transcript',route=>repair?route.continue():route.fulfill({status:503,body:'Synthetic failure'}));
 await activate(page);
 await expect(page.getByRole('status')).toContainText('couldn’t open the transcript');
 const next=page.getByRole('button',{name:'Continue',exact:true});
 await expect(next).toBeDisabled();
 await expect(page.getByRole('button',{name:'Next clip'})).toHaveCount(0);
 await page.keyboard.press('ArrowRight');
 expect(saves).toEqual([]);
 repair=true;
 await page.getByRole('button',{name:'Retry lesson'}).click();
 await expect(page.getByRole('region',{name:'Transcript'})).toContainText('Synthetic transcript for the opening film');
 await expect(next).toBeEnabled();repair=false;await next.click();
 await expect(page.locator('h1')).toHaveText('Synthetic lesson 1');
 await expect(page.getByRole('status')).toContainText('couldn’t open the transcript');
 await expect(next).toBeDisabled(); // A lesson summary alone cannot unlock progression.
 expect(saves).toHaveLength(1);
});

test('no progress while the clip is pending and transcript response is blank',async({page},info)=>{
 let release!:()=>void;
 const waiting=new Promise<void>(resolve=>{release=resolve});
 const saves:number[]=[];
 page.on('request',r=>{if(r.url().endsWith('/service/progress'))saves.push(r.postDataJSON().step)});
 await page.route('**/staging/objects/**',async route=>{await waiting;await route.abort().catch(()=>{})});
 await page.route('**/orientation/service/media?**kind=transcript',r=>r.fulfill({contentType:'text/plain',body:'   '}));
 try{
  await activate(page);
  const next=page.getByRole('button',{name:/^(Continue|Next clip)$/});
  await expect(next).toBeDisabled();
  if(info.project.name==='390'){
   await page.mouse.click(350,250);
   await page.mouse.move(160,350);await page.mouse.down();
   await page.mouse.move(160,190,{steps:6});await page.mouse.up();
  }
  await page.locator('video').evaluate(v=>v.dispatchEvent(new Event('ended')));
  expect(saves).toEqual([]);
 }finally{release()}
 await expect(page.getByRole('button',{name:'Retry lesson'})).toBeVisible();
 await expect(page.getByRole('button',{name:'Continue',exact:true})).toBeDisabled();
 expect(saves).toEqual([]);
});

test('a save error keeps the lesson and retries the same operation exactly once',async({page})=>{
 const ids:string[]=[];
 await page.route('**/orientation/service/progress',async r=>{
  ids.push(r.request().postDataJSON().id);
  if(ids.length===1)return r.fulfill({status:503,body:'Synthetic failure'});
  return r.continue();
 });
 await activate(page);
 await page.getByRole('button',{name:/^(Continue|Next clip)$/}).click();
 await expect(page.getByRole('alert')).toContainText('Your progress could not be saved');
 await expect(page.locator('h1')).toHaveText('Synthetic opening film');
 await page.getByRole('button',{name:'Retry save'}).click();
 await expect(page.locator('h1')).toHaveText('Synthetic lesson 1');
 expect(ids).toHaveLength(2);expect(ids[1]).toEqual(ids[0]);
});
