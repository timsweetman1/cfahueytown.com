import {test,expect} from '@playwright/test';
import {ffmpegClips} from '../../staging/video-course.mjs';

test('a manager can walk the story preview without changing learner activity',async({page},info)=>{
 const encoder=await ffmpegClips();
 let clip:Buffer;
 try{
  await encoder.prepare([['preview.mp4',15]]);
  clip=encoder.clipOf('preview.mp4');
 }finally{await encoder.cleanup()}

 const course={version:'synthetic-stories',cycle:1,cycleKey:'preview:synthetic-stories',preview:true,
  names:['Welcome'],initial:0,signoff:null,ack:['Synthetic acknowledgment'],steps:[
   {kind:'film',module:0,step:0,title:'Opening story',duration:15,transcript:true},
   {kind:'card',module:0,step:1,title:'Your first shift',body:'Synthetic first-shift instructions.'},
   {kind:'quiz',module:0,step:2,prompt:'Pick the second option',choices:['First','Second'],answer:1,explanation:'Practice.'},
   {kind:'finish',module:0,step:3}]};
 const requests:string[]=[];
 await page.route('**/orientation/service/**',async route=>{
  const request=route.request(),url=new URL(request.url());
  const op=url.pathname.split('/').pop();
  requests.push(request.method()+' '+op);
  if(op==='state')return route.fulfill({json:{user:{email:'manager@example.invalid',manager:true,capabilities:['roster.read','roster.write']}}});
  if(op==='previewCourse')return route.fulfill({json:course});
  if(op==='previewMedia'){
   expect(url.searchParams.get('version')).toBe(course.version);
   expect(url.searchParams.get('step')).toBe('0');
   switch(url.searchParams.get('kind')){
    case 'clip':return route.fulfill({json:{url:'/__preview-clip.mp4',expires:new Date(Date.now()+300000).toISOString()}});
    case 'captions':return route.fulfill({contentType:'text/vtt',body:'WEBVTT\n\n00:00:00.000 --> 00:00:15.000\nSynthetic caption\n'});
    case 'transcript':return route.fulfill({contentType:'text/plain',body:'Synthetic transcript.'});
   }
  }
  return route.fulfill({status:404,json:{error:'Unexpected preview request.'}});
 });
 await page.route('**/__preview-clip.mp4',route=>route.fulfill({contentType:'video/mp4',body:clip}));
 await page.addInitScript(()=>sessionStorage.setItem('orientation-player-sound','original learner setting'));
 await page.goto('/orientation/preview');
 await page.getByRole('button',{name:'Watch quietly with captions'}).click();
 const stage=page.locator('.sheet.reels');
 await expect(stage).toBeVisible();
 await expect(stage.locator('.story-bars > span')).toHaveCount(3);
 const box=(await stage.boundingBox())!;
 if(info.project.name==='1366'){
  expect(box.width/box.height).toBeCloseTo(9/16,1);
  expect(box.x).toBeGreaterThan(0);
 }else{
  expect(box.width).toBe(page.viewportSize()!.width);
 }
 const next=page.getByRole('button',{name:'Next clip'});
 await expect(next).toBeEnabled();
 await next.click();
 await expect(page.getByRole('heading',{name:'Your first shift'})).toBeVisible();
 await page.getByRole('button',{name:'Continue',exact:true}).click();
 await page.getByRole('radio',{name:'First'}).check();
 await expect(page.getByText('Not quite',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Next',exact:true}).click();
 await page.getByRole('checkbox',{name:'Synthetic acknowledgment'}).check();
 await page.getByRole('button',{name:'Finish preview'}).click();
 await expect(page.getByRole('heading',{name:'End of preview'})).toBeVisible();
 await expect(page.getByRole('link',{name:'Back to manager home'})).toHaveAttribute('href','/orientation/owner');
 expect(await page.evaluate(()=>Object.fromEntries(Object.entries(sessionStorage).filter(([k])=>k.startsWith('orientation-player-'))))).toEqual({'orientation-player-sound':'original learner setting'});
 expect(await page.evaluate(()=>localStorage.getItem('orientation-stories-hint'))).toBeNull();
 expect(requests.every(r=>['GET state','GET previewCourse','GET previewMedia'].includes(r))).toBe(true);
});
