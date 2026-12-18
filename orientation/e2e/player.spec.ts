import {test,expect,devices,type Page} from '@playwright/test';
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
 // The full-screen phone player hides the header; its close control leads back to it.
 if(info.project.name==='390')await page.getByRole('button',{name:'Close player',exact:true}).click();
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
const {defaultBrowserType:_,...iPhone}=devices['iPhone 13'];
const reached=async(page:Page)=>(await (await page.request.get('/orientation/service/course')).json()).initial as number;
// Drags vertically across the picture, below the chapter bars and above the checkpoint panel and Continue row.
// Touch devices get a real touch sequence, so touch-action and pointer cancellation are exercised too.
async function swipe(page:Page,direction:'up'|'down'){
 const box=(await page.locator('video').boundingBox())!;let bottom=box.y+box.height;
 for(const above of [page.locator('.reels .controls'),page.getByRole('region',{name:'Checkpoint'})])if(await above.count())bottom=Math.min(bottom,(await above.boundingBox())!.y);
 const top=box.y+60,x=box.x+box.width*.35,length=Math.min(240,bottom-top-20),mid=(top+bottom)/2;
 expect(length).toBeGreaterThan(60);
 const [from,to]=direction==='up'?[mid+length/2,mid-length/2]:[mid-length/2,mid+length/2];
 if(await page.evaluate(()=>navigator.maxTouchPoints>0)){
  const cdp=await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y:from}]});
  for(let i=1;i<=6;i++)await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y:from+(to-from)*i/6}]});
  await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await cdp.detach();
 }else{await page.mouse.move(x,from);await page.mouse.down();await page.mouse.move(x,to,{steps:6});await page.mouse.up()}
}
// The full-screen stage: the video box is the viewport, site chrome is hidden, the title sits bottom-left over the picture.
async function expectStage(page:Page){
 const size=page.viewportSize()!,v=page.locator('video'),title=page.getByRole('heading',{level:1});
 await expect(page.locator('.reels')).toBeVisible();
 await expect.poll(async()=>{const b=(await v.boundingBox())!;return [b.x,b.y,b.width,b.height].map(Math.round)}).toEqual([0,0,size.width,size.height]);
 const b=(await v.boundingBox())!;expect(Math.abs(b.height-size.height)).toBeLessThanOrEqual(2);
 for(const chrome of [page.locator('header'),page.locator('.learner-identity'),page.getByRole('link',{name:'Messages'})])await expect(chrome).toBeHidden();
 await expect(title).toBeVisible();const t=(await title.boundingBox())!;
 expect(t.y).toBeGreaterThan(size.height/2);expect(t.x).toBeLessThan(size.width/3);
 for(const name of ['Close player',/^(Unmute|Mute)$/,'Captions off','Transcript','Continue'])await expect(page.getByRole('button',typeof name==='string'?{name,exact:true}:{name})).toBeVisible();
}
test('phone player fills the screen, overlays the title, and swipes between clips',async({page},info)=>{
 test.skip(info.project.name!=='390','phone layout');
 await activate(page);const v=page.locator('video');await expect(v).toHaveJSProperty('paused',false);
 await expectStage(page);
 // Portrait covers the frame edge to edge: no bars beside the picture.
 expect(await v.evaluate(v=>getComputedStyle(v).objectFit)).toBe('cover');
 await expect(page.locator('.reel-captions')).toContainText('Synthetic caption');
 // Hold pauses and the overlay captions stay readable; letting go resumes.
 const box=(await v.boundingBox())!;await page.mouse.move(box.x+box.width/2,box.y+box.height/3);await page.mouse.down();
 await expect(page.getByRole('group',{name:'Video player'})).toHaveClass(/held/);await expect(v).toHaveJSProperty('paused',true);
 await expect(page.locator('.reel-captions')).toBeVisible();await expect(page.locator('.reel-captions')).toHaveCSS('opacity','1');
 await page.mouse.up();await expect(v).toHaveJSProperty('paused',false);await expect(v).toHaveJSProperty('muted',true);
 // No earlier clip: swipe down is refused with a nudge and nothing is recorded.
 await swipe(page,'down');await expect(page.getByRole('group',{name:'Video player'})).toHaveClass(/bump/);
 await expect(page.getByRole('heading',{level:1})).toHaveText('Synthetic opening film');expect(await reached(page)).toBe(0);
 // Swipe up is Continue: same progress call, next clip.
 await swipe(page,'up');await expect(page.getByRole('heading',{level:1})).toHaveText('Synthetic lesson 1');
 await expect.poll(()=>reached(page)).toBe(1);await expectStage(page);
 // Swipe down replays the film without rewriting progress; swipe up returns to lesson 1.
 await swipe(page,'down');await expect(page.getByRole('heading',{level:1})).toHaveText('Synthetic opening film');
 await expect.poll(()=>v.evaluate((v:HTMLVideoElement)=>!v.paused&&v.currentTime<5)).toBe(true);expect(await reached(page)).toBe(1);
 await swipe(page,'up');await expect(page.getByRole('heading',{level:1})).toHaveText('Synthetic lesson 1');expect(await reached(page)).toBe(1);
 // Non-gesture equivalent for going back, and a still tap still toggles sound.
 await page.getByRole('button',{name:'Previous clip',exact:true}).click();await expect(page.getByRole('heading',{level:1})).toHaveText('Synthetic opening film');
 await page.getByRole('button',{name:'Continue',exact:true}).click();await expect(page.getByRole('heading',{level:1})).toHaveText('Synthetic lesson 1');
 await v.click();await expect(v).toHaveJSProperty('muted',false);await v.click();await expect(v).toHaveJSProperty('muted',true);
 // The transcript opens from the rail as a sheet over the video, and closes back to the rail.
 const sheet=page.getByRole('region',{name:'Transcript'});
 await expect(sheet).not.toBeInViewport();
 await page.getByRole('button',{name:'Transcript',exact:true}).click();await expect(sheet).toBeFocused();await expect(sheet).toBeInViewport();
 await expect(sheet).toContainText('Synthetic transcript for lesson 1');await expect(page.getByRole('button',{name:'Continue',exact:true})).toBeVisible();
 if(info.project.name==='390')await playerShot(page,'reels-sheet',info.project.name);
 await page.getByRole('button',{name:'Close transcript',exact:true}).click();await expect(page.getByRole('button',{name:'Transcript',exact:true})).toBeFocused();
 await expect(sheet).not.toBeInViewport();
 // Close leaves the player for the resume screen, with the header back.
 await page.getByRole('button',{name:'Close player',exact:true}).click();
 await expect(page.getByRole('heading',{level:1})).toHaveText('Welcome back');await expect(page.locator('header')).toBeVisible();
 await expect(page.getByText('Next: Synthetic lesson 1',{exact:true})).toBeVisible();
});
test('an unanswered checkpoint refuses swipe-advance until answered',async({page},info)=>{
 test.skip(info.project.name!=='390','phone layout');
 await activate(page);
 for(const next of ['Synthetic lesson 1','Synthetic lesson 2','Synthetic lesson 3','Synthetic lesson 4','Synthetic lesson 5','Synthetic lesson 6','Checkpoint']){
  await page.getByRole('button',{name:'Continue',exact:true}).click();await expect(page.getByRole('heading',{level:1})).toHaveText(next);
 }
 await expect(page.getByRole('heading',{name:'Synthetic question 1.1',exact:true})).toBeVisible();expect(await reached(page)).toBe(7);
 await swipe(page,'up');await expect(page.getByRole('group',{name:'Video player'})).toHaveClass(/bump/);
 await expect(page.getByRole('heading',{name:'Synthetic question 1.1',exact:true})).toBeVisible();expect(await reached(page)).toBe(7);
 await page.getByRole('radio',{name:'Synthetic answer one'}).check();
 await swipe(page,'up');await expect(page.getByRole('heading',{name:'Synthetic question 1.2',exact:true})).toBeVisible();
 await expect.poll(()=>reached(page)).toBe(8);
 // A checkpoint plays the clip it follows (lesson 6), so swipe down shows the clip before it; Continue walks forward to the unanswered question.
 await swipe(page,'down');await expect(page.getByRole('heading',{level:1})).toHaveText('Synthetic lesson 5');expect(await reached(page)).toBe(8);
 await page.getByRole('button',{name:'Continue',exact:true}).click();await expect(page.getByRole('heading',{level:1})).toHaveText('Synthetic lesson 6');
 await page.getByRole('button',{name:'Continue',exact:true}).click();await expect(page.getByRole('heading',{name:'Synthetic question 1.2',exact:true})).toBeVisible();
 expect(await reached(page)).toBe(8);
});
test('desktop keeps the centred vertical player, beside the transcript, and switches live on resize',async({page},info)=>{
 test.skip(info.project.name!=='1366','desktop layout');
 await activate(page);const v=page.locator('video');await expect(v).toHaveJSProperty('paused',false);
 await expect(page.locator('.reels')).toHaveCount(0);await expect(page.locator('header')).toBeVisible();
 await expect(page.getByRole('button',{name:'Close player'})).toHaveCount(0);await expect(page.getByRole('button',{name:'Previous clip'})).toHaveCount(0);
 const reel=(await page.getByRole('group',{name:'Video player'}).boundingBox())!,frame=(await page.locator('.clip-frame').boundingBox())!,video=(await v.boundingBox())!;
 expect(reel.width/reel.height).toBeCloseTo(9/16,2);
 for(const k of ['x','y','width','height'] as const)expect(Math.abs(video[k]-reel[k])).toBeLessThanOrEqual(1);
 expect(await v.evaluate(v=>getComputedStyle(v).objectFit)).toBe('cover');
 expect(Math.abs((reel.x-frame.x)-(frame.x+frame.width-reel.x-reel.width))).toBeLessThanOrEqual(1);
 expect((await page.getByRole('region',{name:'Transcript'}).boundingBox())!.x).toBeGreaterThan(reel.x+reel.width);
 // No swipe on desktop: a drag does not advance.
 await swipe(page,'up');await expect(page.getByRole('heading',{level:1})).toHaveText('Synthetic opening film');expect(await reached(page)).toBe(0);
 await page.setViewportSize({width:390,height:844});await expectStage(page);
 await page.setViewportSize({width:1366,height:768});await expect(page.locator('.reels')).toHaveCount(0);await expect(page.locator('header')).toBeVisible();
});
test.describe('iPhone',()=>{
 test.use({...iPhone,viewport:{width:390,height:844}});
 test('touch: full screen, swipe without page scroll, tap for sound and hold to pause',async({page},info)=>{
  test.skip(info.project.name!=='390','one iPhone run');
  await activate(page);const v=page.locator('video');
  expect(await page.evaluate(()=>matchMedia('(pointer: coarse)').matches)).toBe(true);
  for(const [name,value] of [['playsinline',''],['autoplay','']])await expect(v).toHaveAttribute(name,value);
  await expect(v).toHaveJSProperty('muted',true);await expect(v).toHaveJSProperty('paused',false);
  await expectStage(page);
  // Swipes belong to the player: no panning on the video, no rubber-band or pull-to-refresh on the page.
  expect(await v.evaluate(v=>getComputedStyle(v).touchAction)).toBe('none');
  expect(await page.evaluate(()=>[document.documentElement,document.body].map(e=>getComputedStyle(e).overscrollBehaviorY))).toEqual(['none','none']);
  const box=(await v.boundingBox())!;
  await page.touchscreen.tap(box.x+box.width/2,box.y+box.height/3);await expect(v).toHaveJSProperty('muted',false);
  const cdp=await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:box.width/2,y:box.height/3}]});
  await expect(page.getByRole('group',{name:'Video player'})).toHaveClass(/held/);await expect(v).toHaveJSProperty('paused',true);
  await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await cdp.detach();
  await expect(v).toHaveJSProperty('paused',false);await expect(v).toHaveJSProperty('muted',false);
  await swipe(page,'up');await expect(page.getByRole('heading',{level:1})).toHaveText('Synthetic lesson 1');
  await expect.poll(()=>reached(page)).toBe(1);expect(await page.evaluate(()=>scrollY)).toBe(0);
  await swipe(page,'down');await expect(page.getByRole('heading',{level:1})).toHaveText('Synthetic opening film');
  expect(await page.evaluate(()=>scrollY)).toBe(0);await expectStage(page);
 });
});
test.describe('iPhone landscape',()=>{
 test.use({...iPhone,viewport:{width:844,height:390}});
 test('a touch phone held sideways keeps the full-screen player and follows rotation',async({page},info)=>{
  test.skip(info.project.name!=='390','one iPhone run');
  await activate(page);const v=page.locator('video');await expect(v).toHaveJSProperty('paused',false);
  // Wider than 768px but a coarse pointer: still the phone experience.
  await expectStage(page);
  // Sideways the whole 9:16 picture stays in view rather than a cropped band.
  expect(await v.evaluate(v=>getComputedStyle(v).objectFit)).toBe('contain');
  await swipe(page,'up');await expect(page.getByRole('heading',{level:1})).toHaveText('Synthetic lesson 1');await expect.poll(()=>reached(page)).toBe(1);
  await page.setViewportSize({width:390,height:844});await expectStage(page);
  expect(await v.evaluate(v=>getComputedStyle(v).objectFit)).toBe('cover');
  await page.setViewportSize({width:844,height:390});await expectStage(page);
 });
});
