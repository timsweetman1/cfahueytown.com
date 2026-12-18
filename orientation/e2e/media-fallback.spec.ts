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
