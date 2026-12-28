import {test,expect,devices,type Page} from '@playwright/test';
import {mkdir} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {activate,resume} from './learner-helpers';
const evidence=join(homedir(),'Work/od1/evidence/d6s');
const title=(p:Page)=>p.getByRole('heading',{level:1});
const reached=async(p:Page)=>(await(await p.request.get('/orientation/service/course')).json()).initial;
const pause=async(p:Page)=>{await expect(p.locator('video')).toHaveJSProperty('paused',false);await p.locator('video').evaluate((v:HTMLVideoElement)=>v.pause())};
const end=async(p:Page)=>{await pause(p);await p.locator('video').evaluate(v=>v.dispatchEvent(new Event('ended')))};
const next=(p:Page)=>p.getByRole('button',{name:'Next clip',exact:true});
async function shot(p:Page,name:string){
 await expect(p.locator('.sound-flash')).toBeHidden();
 if(await p.locator('.transcript').count())await expect(p.locator('.transcript')).not.toBeInViewport();
 await mkdir(evidence,{recursive:true});await p.screenshot({path:`${evidence}/${name}.png`,scale:name.startsWith('checkpoint-')?'css':'device',animations:'disabled'});
}
async function stage(p:Page){
 const size=p.viewportSize()!;await expect(p.locator('.reels')).toBeVisible();
 await expect(p.getByRole('button',{name:'Continue',exact:true})).toHaveCount(0);
 await expect(p.getByRole('button',{name:'Previous clip',exact:true})).toHaveText('');await expect(next(p)).toHaveText('');
 await expect(p.locator('.segments')).toHaveCount(0);
 const material=await(await p.request.get('/orientation/service/course')).json();
 const count=material.steps.filter((s:any)=>s.module===material.steps[material.initial].module&&s.kind!=='finish').length;
 await expect(p.locator('.story-bars>span')).toHaveCount(count);
 await expect(p.locator('.story-top')).toContainText(`of ${count}`);
 await expect(p.locator('header')).toBeHidden();
 if(await p.locator('video').count()){
  const b=(await p.locator('video').boundingBox())!;expect([b.x,b.y,b.width,b.height].map(Math.round)).toEqual([0,0,size.width,size.height]);
 }
}
async function touchSwipe(p:Page,up:boolean){
 const c=await p.context().newCDPSession(p),x=100,from=up?270:150,to=up?150:270;
 await c.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y:from}]});
 for(let i=1;i<=6;i++)await c.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y:from+(to-from)*i/6}]});
 await c.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await c.detach();
}
test('desktop keeps chapters, keyboard, transcript and explicit Continue at clip end',async({page},info)=>{
 test.skip(info.project.name!=='1366');await activate(page);await pause(page);
 const v=page.locator('video'),player=page.getByRole('group',{name:'Video player'});
 await expect(page.locator('.reels')).toHaveCount(0);await expect(page.locator('header')).toBeVisible();
 const b=(await player.boundingBox())!;expect(b.width/b.height).toBeCloseTo(9/16,2);
 await expect(page.getByRole('region',{name:'Transcript'})).toBeVisible();
 await page.getByRole('button',{name:/^Chapter 3:/}).click();await expect(v).toHaveJSProperty('currentTime',90);
 await player.focus();await player.press('ArrowLeft');await expect(v).toHaveJSProperty('currentTime',45);
 await player.press('ArrowRight');await expect(v).toHaveJSProperty('currentTime',90);
 await player.press('M');await expect(v).toHaveJSProperty('muted',false);
 await player.press('Space');await expect(v).toHaveJSProperty('paused',false);await player.press('Space');await expect(v).toHaveJSProperty('paused',true);
 await v.evaluate(v=>v.dispatchEvent(new Event('ended')));expect(await reached(page)).toBe(0);
 await page.getByRole('button',{name:'Continue',exact:true}).click();await expect(title(page)).toHaveText('Synthetic lesson 1');
 await page.setViewportSize({width:390,height:844});await stage(page);
 await page.setViewportSize({width:1366,height:768});await expect(page.getByRole('button',{name:'Continue',exact:true})).toBeVisible();
});
test('resume keeps the right second, blocked play stays on the clip',async({page})=>{
 await activate(page);await pause(page);
 await page.locator('video').evaluate((v:HTMLVideoElement)=>{v.currentTime=62;v.dispatchEvent(new Event('timeupdate'))});
 await page.addInitScript(()=>{HTMLMediaElement.prototype.play=()=>Promise.reject(new DOMException('Synthetic rejection'))});
 await page.reload();await resume(page);
 await expect(page.getByRole('button',{name:'Play video',exact:true})).toBeVisible();
 await expect(page.locator('video')).toHaveJSProperty('autoplay',false);
 await expect(page.locator('video')).toHaveJSProperty('paused',true);
 await expect.poll(()=>page.locator('video').evaluate((v:HTMLVideoElement)=>v.currentTime)).toBe(60);expect(await reached(page)).toBe(0);
});
async function stories(page:Page,capture=false){
 await activate(page);await pause(page);await stage(page);
 const v=page.locator('video');await expect(v).toHaveJSProperty('muted',true);
 await expect(page.locator('.story-hint')).toHaveText('Tap left to go back · middle to pause · right for next');
 if(capture)await shot(page,'tc-4-hint');
 // First tap dismisses the hint; overlay controls never advance.
 await page.getByRole('button',{name:'Unmute',exact:true}).click();await expect(v).toHaveJSProperty('muted',false);
 await expect(page.locator('.story-hint')).toHaveCount(0);expect(await reached(page)).toBe(0);
 await v.evaluate((v:HTMLVideoElement)=>{v.currentTime=v.duration*0.4;v.dispatchEvent(new Event('timeupdate'))});
 await expect(page.locator('.story-bars [data-state=current] i')).toHaveCSS('transform','matrix(0.4, 0, 0, 1, 0, 0)');
 if(capture)await shot(page,'tc-1-bars');
 // Hold freezes playback and its segment; release resumes without navigating.
 await page.mouse.move(200,200);await page.mouse.down();await expect(page.locator('.reel')).toHaveClass(/held/);
 await expect(v).toHaveJSProperty('paused',true);const fill=await page.locator('.story-bars [data-state=current] i').getAttribute('style');
 await page.waitForTimeout(300);expect(await page.locator('.story-bars [data-state=current] i').getAttribute('style')).toBe(fill);
 await page.mouse.up();await expect(v).toHaveJSProperty('paused',false);expect(await reached(page)).toBe(0);
 // A tap in the middle third pauses and shows a play mark; a second tap plays. Neither navigates.
 const mid=page.viewportSize()!.width/2;
 await page.mouse.click(mid,200);await expect(v).toHaveJSProperty('paused',true);await expect(page.locator('.pause-mark')).toBeVisible();
 await expect(page.getByRole('button',{name:'Play',exact:true})).toHaveCount(1);
 if(capture)await shot(page,'tap-pause');
 await page.mouse.click(mid,200);await expect(v).toHaveJSProperty('paused',false);await expect(page.locator('.pause-mark')).toHaveCount(0);
 await expect(title(page)).toHaveText('Synthetic opening film');expect(await reached(page)).toBe(0);
 await page.getByRole('button',{name:'Pause',exact:true}).focus();await page.keyboard.press('Enter');await expect(v).toHaveJSProperty('paused',true);
 await v.evaluate((v:HTMLVideoElement)=>v.pause());
 await page.getByRole('button',{name:'Captions off',exact:true}).click();await expect.poll(()=>v.evaluate((v:HTMLVideoElement)=>v.textTracks[0].mode)).toBe('hidden');
 await page.getByRole('button',{name:'Captions on',exact:true}).click();
 await page.getByRole('button',{name:'Transcript',exact:true}).click();await expect(page.getByRole('region',{name:'Transcript'})).toBeFocused();
 await page.getByRole('button',{name:'Close transcript',exact:true}).click();expect(await reached(page)).toBe(0);
 if(capture)await shot(page,'tc-2-before');
 await next(page).click({position:{x:100,y:200}});await expect(title(page)).toHaveText('Synthetic lesson 1');await pause(page);
 await next(page).click({position:{x:100,y:200}});await expect(title(page)).toHaveText('Synthetic lesson 2');await pause(page);
 await expect(page.locator('.story-bars [data-state=done]')).toHaveCount(2);
 if(capture)await shot(page,'tc-2-after');
 // Accessible button activation and reverse gesture do not rewrite saved progress.
 await page.getByRole('button',{name:'Previous clip',exact:true}).focus();await page.keyboard.press('Enter');await expect(title(page)).toHaveText('Synthetic lesson 1');await pause(page);expect(await reached(page)).toBe(2);
 await next(page).focus();await page.keyboard.press('Enter');await expect(title(page)).toHaveText('Synthetic lesson 2');
 for(let i=3;i<=6;i++){await end(page);await expect(title(page)).toHaveText(`Synthetic lesson ${i}`)}
 await end(page);await expect(title(page)).toHaveText('Checkpoint');
 const card=page.locator('.checkpoint-card'),question=(n:number)=>page.getByRole('heading',{name:`Synthetic question 1.${n}`,exact:true});
 const size=page.viewportSize()!;
 await expect(question(1)).toBeVisible();
 expect(await card.boundingBox()).toEqual({x:0,y:0,...size});
 await expect(page.locator('.reels,.story-zone,.story-bars,.media-transcript,video')).toHaveCount(0);
 await expect(page.getByRole('button',{name:/clip|back|next|continue/i})).toHaveCount(0);
 await expect(page.locator('header')).toBeHidden();
 const saves:number[]=[];
 page.on('request',r=>{if(r.url().endsWith('/service/progress'))saves.push(r.postDataJSON().step)});
 // Both old tap zones and both swipe directions must leave the card untouched.
 for(const x of [8,size.width-8]){
  await page.mouse.click(x,140);
  await expect(question(1)).toBeVisible();
 }
 for(const up of [true,false]){
  await touchSwipe(page,up);
  await expect(question(1)).toBeVisible();
 }
 expect(saves).toEqual([]);expect(await reached(page)).toBe(7);
 const close=page.getByRole('button',{name:'Close player',exact:true});
 await close.click();await expect(title(page)).toHaveText('Welcome back');
 await page.reload();await resume(page);await expect(question(1)).toBeVisible();
 await expect(v).toHaveCount(0);
 if(capture)await shot(page,'checkpoint-question');
 const options=card.locator('.option');
 await page.getByRole('radio',{name:'Synthetic answer one'}).click();
 await expect(card.getByRole('status')).toHaveText('Correct');
 await expect(options.first()).toHaveCSS('background-color','rgb(17, 116, 63)');
 await expect(options.first()).toContainText('✓');await expect(options.first()).toContainText('Correct');
 await expect(card.getByRole('radio').first()).toBeDisabled();
 if(capture)await shot(page,'checkpoint-correct');
 await expect(question(2)).toBeVisible();expect(await reached(page)).toBe(8);
 await page.getByRole('radio',{name:'Synthetic answer one'}).click();
 await expect(options.nth(0)).toContainText('✕');await expect(options.nth(0)).toContainText('Not quite');
 await expect(options.nth(0)).toHaveCSS('color','rgb(163, 15, 40)');
 await expect(options.nth(1)).toContainText('Correct answer');
 await expect(options.nth(1)).toHaveCSS('background-color','rgb(17, 116, 63)');
 await expect(card.getByRole('status')).toContainText('Synthetic explanation.');
 await expect(card.getByRole('radio').first()).toBeChecked();
 await expect(card.locator('input:enabled')).toHaveCount(0);
 await expect(v).toHaveCount(0);expect(await reached(page)).toBe(9);
 if(capture)await shot(page,'checkpoint-wrong');
 await page.waitForTimeout(1200);
 await expect(question(2)).toBeVisible();
 await close.click();await resume(page);await expect(question(2)).toBeVisible();
 await expect(options.nth(1)).toContainText('Correct answer');
 await card.getByRole('button',{name:'Next',exact:true}).click();
 await expect(question(3)).toBeVisible();expect(saves).toEqual([7,8]);
 await close.click();await expect(title(page)).toHaveText('Welcome back');
 await page.reload();await resume(page);await expect(question(3)).toBeVisible();
 await expect(page.getByRole('button',{name:'Previous clip',exact:true})).toHaveCount(0);
 // The following real clip restores Stories, including its back gesture.
 await page.getByRole('radio').nth(2).click();await expect(title(page)).toHaveText('Synthetic lesson 7');await pause(page);
 await stage(page);await expect(page.locator('.story-hint')).toHaveCount(0);
 await page.getByRole('button',{name:'Previous clip',exact:true}).click({position:{x:40,y:150}});
 await expect(title(page)).toHaveText('Synthetic lesson 6');expect(await reached(page)).toBe(10);
}
test('390px Stories progression and checkpoint gating',async({page},info)=>{test.skip(info.project.name!=='390');await stories(page)});
const {defaultBrowserType:_,...iphone}=devices['iPhone 13'];
for(const landscape of [false,true])test.describe(landscape?'iPhone landscape':'iPhone portrait',()=>{
 test.use({...iphone,viewport:landscape?{width:844,height:390}:{width:390,height:844}});
 test('Stories touch, bars and checkpoint cards',async({page},info)=>{test.skip(info.project.name!=='390');await stories(page,!landscape)});
 test('swipe up/down and reduced motion',async({page},info)=>{
  test.skip(info.project.name!=='390');await activate(page);await pause(page);await page.emulateMedia({reducedMotion:'reduce'});
  await touchSwipe(page,true);await expect(title(page)).toHaveText('Synthetic lesson 1');await pause(page);
  await touchSwipe(page,false);await expect(title(page)).toHaveText('Synthetic opening film');
  await expect(page.locator('.tap-flash')).toBeHidden();expect(await page.evaluate(()=>scrollY)).toBe(0);
 });
});

test('capture two synthetic story taps',async({page,browser},info)=>{
 test.skip(info.project.name!=='390');await activate(page);await pause(page);
 const context=await browser.newContext({...iphone,baseURL:'http://127.0.0.1:8796',storageState:await page.context().storageState()});
 await context.addInitScript(()=>{sessionStorage.setItem('orientation-open-course','1');localStorage.setItem('orientation-stories-hint','1')});
 const p=await context.newPage();await p.goto('/orientation');
 await p.getByRole('button',{name:'Watch quietly with captions'}).click();
 await expect(title(p)).toHaveText('Synthetic opening film');await pause(p);
 // Enlarge the capture surface while keeping the phone's CSS viewport and touch coordinates.
 const cdp=await context.newCDPSession(p);
 await cdp.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:iphone.deviceScaleFactor,mobile:true,scale:2});
 await cdp.send('Emulation.setVisibleSize',{width:780,height:1688});
 await expect(p.locator('.story-top')).toContainText('1 of 10');
 // The 2x capture halves touch coordinates: 700 lands at x=350 of 390, inside the right (next) third.
 await mkdir(evidence,{recursive:true});
 await p.screencast.start({path:join(evidence,'tc-2-tap.webm'),size:{width:780,height:1688}});
 await p.waitForTimeout(400);await p.touchscreen.tap(700,600);await expect(title(p)).toHaveText('Synthetic lesson 1');await pause(p);
 await p.waitForTimeout(400);await p.touchscreen.tap(700,600);await expect(title(p)).toHaveText('Synthetic lesson 2');await pause(p);await p.waitForTimeout(400);
 await p.screencast.stop();await context.close();
});

test('opening the transcript pauses a playing clip and ignores a queued end event',async({page},info)=>{
 if(info.project.name==='390')await page.setViewportSize({width:320,height:568});
 await activate(page,undefined,true);
 const v=page.locator('video'),read=page.getByRole('button',{name:'Transcript',exact:true});
 await expect(v).toHaveJSProperty('muted',false);
 await expect(v).toHaveJSProperty('paused',false);
 const transcript=page.getByRole('region',{name:'Transcript'});
 await read.click();
 await expect(transcript).toBeFocused();
 await expect(v).toHaveJSProperty('paused',true);
 await v.evaluate(v=>v.dispatchEvent(new Event('ended')));
 await expect(transcript).toBeInViewport();
 await expect(title(page)).toHaveText('Synthetic opening film');
 expect(await reached(page)).toBe(0);
 await page.keyboard.press('Escape');
 await expect(read).toBeFocused();await expect(v).toHaveJSProperty('paused',true);
 await read.press('Enter');
 await transcript.getByRole('button',{name:'Resume video'}).click();
 await expect(v).toHaveJSProperty('paused',false);
 await read.click();
 await expect(v).toHaveJSProperty('paused',true);
 if(info.project.name==='390'){
  await expect(page.getByRole('button',{name:'Next clip'})).toHaveCount(0);
  await mkdir(evidence,{recursive:true});
  await page.screenshot({path:join(evidence,'transcript-320.png'),animations:'disabled'});
 }
 await page.getByRole('button',{name:'Continue',exact:true}).click();
 await expect(title(page)).toHaveText('Synthetic lesson 1');
 expect(await reached(page)).toBe(1);
});

test('a pinned text card shows its instructions without loading a clip or placeholder notes',async({page})=>{
 await activate(page);
 await pause(page);
 // Simulate a past manifest on the same synthetic account, without touching its saved version.
 await page.route('**/orientation/service/state?open=start',async route=>{
  const response=await route.fetch(),data=await response.json();
  data.course.steps[0]={kind:'card',step:0,module:0,title:'Practice card',body:'Practice the first task with your trainer.',placeholder:{type:'photo',note:'For editors only'}};
  await route.fulfill({response,json:data});
 });
 const requests:string[]=[];
 page.on('request',request=>{if(request.url().includes('/service/media?'))requests.push(request.url())});
 await page.goto('/orientation/start');await resume(page);
 await expect(page.getByRole('region',{name:'Practice card'})).toContainText('Practice the first task with your trainer.');
 await expect(page.getByText('For editors only')).toHaveCount(0);
 await expect(page.locator('video')).toHaveCount(0);
 expect(requests).toEqual([]);
 await page.getByRole('button',{name:'Continue',exact:true}).click();
 await expect(title(page)).toHaveText('Synthetic lesson 1');
 expect(await reached(page)).toBe(1);
});
