import {test,expect} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import {activate,resume,shot} from './learner-helpers';
import {login,headers} from './trainer-helpers';

test('A07–A09 invite, quiet lesson, resume, checkpoint recovery and dated finish',async({page},info)=>{
 test.setTimeout(240000);
 const loaded=new Set<string>();
 page.on('request',r=>{if(r.url().includes('/staging/objects/'))loaded.add(new URL(r.url()).pathname)});
 await activate(page);
 const video=page.locator('video');
 await expect(video).toHaveAttribute('playsinline','');
 await expect(video).toHaveAttribute('preload','metadata');
 await expect(video).toHaveJSProperty('muted',true);
 await expect(video).toHaveAttribute('autoplay','');
 await expect.poll(()=>video.evaluate((v:HTMLVideoElement)=>v.currentTime>0&&!v.paused)).toBe(true);
 await expect.poll(()=>video.evaluate((v:HTMLVideoElement)=>v.textTracks[0]?.mode==='showing'&&!!v.textTracks[0]?.activeCues?.length)).toBe(true);
 await expect(page.getByRole('region',{name:'Transcript'})).toContainText('Synthetic transcript for the opening film');
 expect(loaded.size).toBe(1);
 await page.reload();await resume(page);
 await expect(page.getByRole('heading',{level:1})).toHaveText('Synthetic opening film');
 await page.getByRole('button',{name:/^(Continue|Next clip)$/}).click();
 await expect(page.getByRole('heading',{level:1})).toHaveText('Synthetic lesson 1');
 await expect.poll(()=>video.evaluate((v:HTMLVideoElement)=>v.currentTime>0&&!v.paused)).toBe(true);
 await page.reload();
 await expect(page.getByText('Next: Synthetic lesson 1',{exact:true})).toBeVisible();
 await expect(page.locator('video')).toHaveCount(0);
 await shot(page,'home',info.project.name);
 await resume(page);
 await expect.poll(()=>video.evaluate((v:HTMLVideoElement)=>!!v.textTracks[0]?.activeCues?.length)).toBe(true);
 await video.evaluate((v:HTMLVideoElement)=>v.pause());
 await shot(page,'lesson',info.project.name);
 const skip=await page.request.post('/orientation/service/progress',{headers,data:{step:61,id:crypto.randomUUID(),cycleKey:'synthetic-video-1',agreed:[true,true]}});
 expect(skip.status()).toBe(409);
 await page.goto('/orientation/lesson/61?step=61#finish');
 await expect(page.getByText('Next: Synthetic lesson 1',{exact:true})).toBeVisible();
 await page.goBack();await resume(page);
 await expect(page.getByRole('heading',{level:1})).toHaveText('Synthetic lesson 1');
 const material=await (await page.request.get('/orientation/service/course')).json();
 let misses=0;
 for(let pos=1;pos<material.steps.length-1;pos++){
  const step=material.steps[pos];
  if(step.kind==='quiz'){
   await expect(page.getByRole('heading',{name:step.prompt,exact:true})).toBeVisible();
   const question=Number(step.prompt.split('.').at(-1))-1;
   const correct=(step.module+question)%3;
   await page.getByRole('radio').nth((correct+1)%3).click();
   if(info.project.name==='1366')await page.getByRole('button',{name:'Check answer',exact:true}).click();
   const options=page.locator('.answers .option');
   await expect(options.nth((correct+1)%3)).toContainText('Not quite');
   await expect(options.nth(correct)).toContainText('Correct answer');
   await expect(page.locator('.answer-result')).toContainText('Synthetic explanation.');
   await expect(page.getByRole('radio').first()).toBeDisabled();
   if(info.project.name==='1366'){
    await expect(video).toHaveJSProperty('paused',true);
    await expect(page.getByRole('region',{name:'Transcript'})).toBeVisible();
    await video.evaluate(v=>v.dispatchEvent(new Event('ended')));
   }else await expect(video).toHaveCount(0);
   const current=await (await page.request.get('/orientation/service/course')).json();
   expect(current.initial).toBe(pos+1);misses++;
   await expect(page.getByRole('heading',{name:step.prompt,exact:true})).toBeVisible();
   await page.getByRole('button',{name:'Next',exact:true}).click();
  }else{
   await expect(page.getByRole('heading',{level:1})).toHaveText(step.title);
   await page.getByRole('button',{name:/^(Continue|Next clip)$/}).click();
  }
  const next=material.steps[pos+1];
  await expect(page.getByRole('heading',{level:1})).toHaveText(next.kind==='quiz'?'Checkpoint':next.kind==='finish'?'Finish orientation':next.title);
  if(step.kind==='quiz'){
   await page.reload();await resume(page);
   const saved=await (await page.request.get('/orientation/service/course')).json();
   expect(saved.initial).toBe(pos+1);
  }
 }
 expect(misses).toBe(18);
 for(const box of await page.getByRole('checkbox').all())await box.check();
 await page.getByRole('button',{name:'Sign and finish',exact:true}).dblclick();
 await expect(page.getByRole('heading',{name:'Orientation receipt',exact:true})).toBeVisible();
 const plan=page.getByRole('region',{name:/your first shift plan/i});
 await expect(plan).toBeVisible();
 await expect(plan).toContainText('Workstream');
 await expect(plan.getByRole('listitem').first()).toBeVisible();
 const receipt=await page.getByTestId('receipt-id').innerText();
 expect(receipt).toMatch(/^[a-f0-9-]{36}$/);
 expect(Date.parse(await page.locator('time').getAttribute('datetime')||'')).toBeGreaterThan(Date.now()-120000);
 // Distinct request IDs also replay the same receipt, even after a lost response.
 for(const id of [receipt,crypto.randomUUID()]){
  const retry=await page.request.post('/orientation/service/progress',{headers,data:{step:61,id,cycleKey:'synthetic-video-1',agreed:[true,true]}});
  expect(retry.ok()).toBe(true);expect((await retry.json()).signoff.receipt).toBe(receipt);
 }
 expect(await (await page.request.get('/__e2e/evidence')).json()).toEqual({receipts:1,events:1});
 await page.reload();await expect(page.getByTestId('receipt-id')).toHaveText(receipt);
 await expect(plan).toBeVisible();
 await shot(page,'receipt',info.project.name);

 // A signed receipt still leaves all 18 misses visible to the owner.
 await login(page,'owner@example.invalid');
 const missed=material.steps.flatMap((s:any,i:number)=>s.kind==='quiz'?[i+1]:[]).join(', ');
 await expect(page.locator('[data-record="maya@example.invalid"]')).toContainText('Missed checkpoint steps '+missed);
 await page.goto('/orientation/records');
 const record=page.locator('.rec-learner').filter({hasText:'maya@example.invalid'});
 await expect(record).toContainText('62 / 62 steps');
 await expect(record).toContainText('Missed checkpoint steps '+missed);
 await record.getByRole('button',{name:'History',exact:true}).click();
 const round=page.getByRole('dialog').locator('.rec-cycle').filter({hasText:'synthetic-video-1'});
 await expect(round).toContainText('Missed checkpoint steps '+missed);
 await expect(round).toContainText(receipt);
 await page.goto('/orientation/admin');
 const download=page.waitForEvent('download');
 await page.getByRole('button',{name:'Download audit CSV'}).click();
 const csv=await readFile(await (await download).path(),'utf8');
 expect(csv).toContain('"checkpoint.missed"');
 expect(csv).toContain('"synthetic-video-1","8"');
 expect(csv).not.toContain('Synthetic answer');

 // Repeat from the same manager entry used on shift, without sending a new invitation.
 await page.goto('/orientation/records?status=complete');
 await record.getByRole('checkbox',{name:'Select maya@example.invalid for repeat orientation'}).check();
 await page.getByRole('button',{name:'Recertify (1)',exact:true}).click();
 const confirmation=page.getByRole('dialog',{name:'Assign full orientation again'});
 await expect(confirmation).toContainText('No email will be sent.');
 await confirmation.getByRole('button',{name:'Assign full orientation again (1)'}).click();
 await expect(page.getByText('Repeat assignments · 1',{exact:false})).toBeVisible();
 await expect(record).toContainText('Cycle 2 · 0 / 62 steps');
 await record.getByRole('button',{name:'History',exact:true}).click();
 const previous=round.filter({hasText:'Cycle 1'});
 await expect(previous).toContainText(receipt);
 await expect(previous).toContainText('Missed checkpoint steps '+missed);
 await expect(round.filter({hasText:'Cycle 2'})).toContainText('0 of 62 steps');
 await login(page,'maya@example.invalid');
 await expect(page.getByRole('heading',{level:1})).toHaveText('A fresh start');
 await expect(page.getByRole('button',{name:'Start with sound'})).toBeVisible();
 const nextCourse=await (await page.request.get('/orientation/service/course')).json();
 expect(nextCourse).toMatchObject({initial:0,cycle:2,version:'synthetic-video-1',signoff:null});
 expect(nextCourse.cycleKey).not.toBe('synthetic-video-1');
 expect(await (await page.request.get('/__e2e/evidence')).json()).toEqual({receipts:1,events:1});
});

test('blocked autoplay and failed playback keep transcript progression available',async({page})=>{
 await page.addInitScript(()=>{HTMLMediaElement.prototype.play=()=>Promise.reject(new DOMException('Synthetic autoplay rejection','NotAllowedError'))});
 await activate(page);
 await expect(page.getByRole('button',{name:'Play video',exact:true})).toBeVisible();
 await expect(page.locator('video')).toHaveAttribute('poster',/^data:image/);
 await expect(page.getByRole('region',{name:'Transcript'})).toContainText('Synthetic transcript');
 await page.route('**/staging/objects/**',route=>route.abort());
 await page.getByRole('button',{name:/^(Continue|Next clip)$/}).click();
 await expect(page.getByRole('status')).toContainText('Video is unavailable');
 await expect(page.getByRole('region',{name:'Transcript'})).toContainText('Synthetic transcript for lesson 1');
 await page.getByRole('button',{name:/^(Continue|Next clip)$/}).click();
 await expect(page.getByRole('heading',{level:1})).toHaveText('Synthetic lesson 2');
});

test('the original course also locks a miss and advances a correct answer',async({page},info)=>{
 const phone=info.project.name==='390';
 await login(page,phone?'jo@example.invalid':'sam@example.invalid');
 const {cycleKey}=await (await page.request.get('/orientation/service/course')).json();
 for(let step=0;step<6;step++){
  const saved=await page.request.post('/orientation/service/progress',{headers,data:{cycleKey,step,id:crypto.randomUUID()}});
  expect(saved.ok()).toBe(true);
 }
 await page.goto('/orientation/course');
 const question=(n:number)=>page.getByRole('heading',{name:`Synthetic question 1.${n}`,exact:true});
 await expect(question(1)).toBeVisible();
 if(phone){
  await expect(page.getByRole('button',{name:/Back/})).toHaveCount(0);
  await page.getByRole('button',{name:'Close player'}).click();
  await resume(page);await expect(question(1)).toBeVisible();
 }
 const answer=async()=>{
  await page.getByRole('radio').nth(1).click();
  if(!phone)await page.getByRole('button',{name:/Check answer/}).click();
 };
 await answer();
 const options=page.locator('.answers .option');
 await expect(options.nth(0)).toContainText('Correct answer');
 await expect(options.nth(1)).toContainText('Not quite');
 await expect(page.locator('.answer-result')).toContainText('Synthetic explanation.');
 await expect(page.getByRole('radio').nth(1)).toBeDisabled();
 await page.getByRole('button',{name:'Next',exact:true}).click();
 await expect(question(2)).toBeVisible();
 await answer();await expect(options.nth(1)).toContainText('Correct');
 await expect(question(3)).toBeVisible();
 await page.reload();await expect(question(3)).toBeVisible();
});
