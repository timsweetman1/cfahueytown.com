import {test,expect,type Page} from '@playwright/test';
import {mkdir} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {activate,resume} from './learner-helpers';
export async function playerShot(page:Page,name:string,width:string){
 const dir=join(homedir(),'Work/od1/evidence/d6c');await mkdir(dir,{recursive:true});
 await page.screenshot({path:join(dir,`${name}-${width}.png`),fullPage:true});
}
test('film sound, hold, chapters, keyboard, captions and transcript',async({page},info)=>{
 await activate(page);const v=page.locator('video'),player=page.getByRole('group',{name:'Video player'});
 await expect(v).toHaveJSProperty('muted',true);
 for(const [name,value] of [['playsinline',''],['autoplay',''],['preload','metadata']])await expect(v).toHaveAttribute(name,value);
 await expect.poll(()=>v.evaluate((v:HTMLVideoElement)=>!v.paused&&!!v.textTracks[0]?.activeCues?.length)).toBe(true);
 await expect(v.locator('track')).toHaveAttribute('default','');
 await expect(page.getByText('Tap for sound',{exact:true})).toBeVisible();
 await playerShot(page,'player',info.project.name);
 const box=(await v.boundingBox())!;await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();
 await expect(player).toHaveClass(/held/);await expect(page.locator('.held-captions')).toContainText('Synthetic caption');await expect(v).toHaveJSProperty('paused',true);
 if(info.project.name==='390')await playerShot(page,'held',info.project.name);
 await page.mouse.up();await expect(v).toHaveJSProperty('paused',false);await expect(v).toHaveJSProperty('muted',true);
 await v.click();await expect(v).toHaveJSProperty('muted',false);await expect(page.getByText('Tap for sound',{exact:true})).toHaveCount(0);
 await v.click();await expect(v).toHaveJSProperty('muted',true);
 await v.evaluate((v:HTMLVideoElement)=>v.pause());
 for(const [i,second] of [[2,45],[3,90],[4,135]]){
  await page.getByRole('button',{name:new RegExp('^Chapter '+i+':')}).click();
  await expect.poll(()=>v.evaluate((v:HTMLVideoElement)=>v.currentTime)).toBe(second);
 }
 await player.focus();await player.press('ArrowLeft');await expect(v).toHaveJSProperty('currentTime',90);
 await player.press('ArrowRight');await expect(v).toHaveJSProperty('currentTime',135);
 await player.press('M');await expect(v).toHaveJSProperty('muted',false);
 await player.press('Space');await expect(v).toHaveJSProperty('paused',false);
 await player.press('Space');await expect(v).toHaveJSProperty('paused',true);
 await page.getByRole('button',{name:'Captions off',exact:true}).click();
 await expect.poll(()=>v.evaluate((v:HTMLVideoElement)=>v.textTracks[0].mode)).toBe('hidden');
 await page.getByRole('button',{name:'Captions on',exact:true}).click();
 await expect.poll(()=>v.evaluate((v:HTMLVideoElement)=>v.textTracks[0].mode)).toBe('showing');
 await page.getByRole('button',{name:'Transcript',exact:true}).click();await expect(page.getByRole('region',{name:'Transcript'})).toBeFocused();
 await page.getByRole('button',{name:'Continue',exact:true}).click();await expect(v).toHaveJSProperty('muted',false);
 await expect(page.getByText('Tap for sound',{exact:true})).toHaveCount(0);
 await page.getByRole('button',{name:'Not you? Switch account',exact:true}).click();
 await expect(page.getByRole('heading',{level:1})).toHaveText('Sign in to orientation');
 expect(await page.evaluate(()=>Object.keys(sessionStorage).filter(k=>k.startsWith('orientation-player-')))).toEqual([]);
});
test('reload resumes two seconds back and rejected play shows poster',async({page})=>{
 await activate(page);const v=page.locator('video');
 await expect(v).toHaveJSProperty('paused',false);
 await v.evaluate((v:HTMLVideoElement)=>{v.pause();v.currentTime=62;v.dispatchEvent(new Event('timeupdate'))});
 await page.addInitScript(()=>{HTMLMediaElement.prototype.play=()=>Promise.reject(new DOMException('Synthetic rejection'))});
 await page.reload();await resume(page);
 await expect.poll(()=>v.evaluate((v:HTMLVideoElement)=>v.readyState)).toBeGreaterThan(0);
 expect(await v.evaluate((v:HTMLVideoElement)=>v.currentTime)).toBeCloseTo(60,0);
 await expect(page.getByRole('button',{name:'Play video',exact:true})).toBeVisible();
 await expect(page.getByRole('img',{name:'Video preview',exact:true})).toBeVisible();
});
test('visibility and intersection pause real playback, end retains single Continue',async({page})=>{
 await activate(page);const v=page.locator('video');await expect(v).toHaveJSProperty('paused',false);
 await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:true});document.dispatchEvent(new Event('visibilitychange'))});
 await expect(v).toHaveJSProperty('paused',true);
 await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:false});document.dispatchEvent(new Event('visibilitychange'))});
 await v.evaluate((v:HTMLVideoElement)=>v.play());
 await v.evaluate(v=>{v.style.transform='translateY(2000px)'});await expect(v).toHaveJSProperty('paused',true);
 await v.evaluate((v:HTMLVideoElement)=>{v.style.transform='';v.currentTime=v.duration-.2;return v.play()});
 await expect(v).toHaveJSProperty('ended',true);
 await expect(page.getByRole('button',{name:'Continue',exact:true})).toHaveCount(1);
});
