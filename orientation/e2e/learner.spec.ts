import {test,expect} from '@playwright/test';
import {activate,resume,shot} from './learner-helpers';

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
 await page.getByRole('button',{name:'Continue',exact:true}).click();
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
 const headers={origin:'http://127.0.0.1:8796'};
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
   await page.getByRole('radio').nth((correct+1)%3).check();
   // Accelerate the synthetic replay while still waiting for its real ended event.
   await video.evaluate((v:HTMLVideoElement)=>{v.playbackRate=3;v.currentTime=1.5;v.pause()});
   await page.getByRole('button',{name:'Check answer',exact:true}).click();
   await expect(page.getByRole('status')).toContainText('Replaying the explanation');
   await expect.poll(()=>video.evaluate((v:HTMLVideoElement)=>v.currentTime<1.5&&!v.paused)).toBe(true);
   await expect(page.getByRole('radio').first()).toBeEnabled({timeout:10000});
   const current=await (await page.request.get('/orientation/service/course')).json();
   expect(current.initial).toBe(pos);misses++;
   await page.getByRole('radio').nth(correct).check();
   await page.getByRole('button',{name:'Check answer',exact:true}).click();
  }else{
   await expect(page.getByRole('heading',{level:1})).toHaveText(step.title);
   await page.getByRole('button',{name:'Continue',exact:true}).click();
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
 await shot(page,'receipt',info.project.name);
});

test('blocked autoplay and failed playback keep transcript progression available',async({page})=>{
 await page.addInitScript(()=>{HTMLMediaElement.prototype.play=()=>Promise.reject(new DOMException('Synthetic autoplay rejection','NotAllowedError'))});
 await activate(page);
 await expect(page.getByRole('button',{name:'Play video',exact:true})).toBeVisible();
 await expect(page.locator('video')).toHaveAttribute('poster',/^data:image/);
 await expect(page.getByRole('region',{name:'Transcript'})).toContainText('Synthetic transcript');
 await page.route('**/staging/objects/**',route=>route.abort());
 await page.getByRole('button',{name:'Continue',exact:true}).click();
 await expect(page.getByRole('status')).toContainText('Video is unavailable');
 await expect(page.getByRole('region',{name:'Transcript'})).toContainText('Synthetic transcript for lesson 1');
 await page.getByRole('button',{name:'Continue',exact:true}).click();
 await expect(page.getByRole('heading',{level:1})).toHaveText('Synthetic lesson 2');
});
