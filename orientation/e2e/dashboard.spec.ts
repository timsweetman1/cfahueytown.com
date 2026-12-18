import {test,expect} from '@playwright/test';
import {mkdir,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {homedir} from 'node:os';
import {login,cards,headers} from './trainer-helpers';
import {get,sharedCard} from './comms-helpers';

test('C03: staff search finds the canary while learner dashboard and audit CSV do not',async({page})=>{
 await page.setViewportSize({width:1440,height:900});
 await login(page);
 const card=await sharedCard(page);
 const {channels}=await get(page,'channels');
 const channel=channels.find((c:any)=>c.station===card.station.id);
 const commandId=crypto.randomUUID(),canary='synthetic-staff-search-'+crypto.randomUUID();
 const leaks:string[]=[];
 page.on('console',message=>{if(message.text().includes(canary))leaks.push('console')});
 page.on('request',request=>{
  if([request.url(),request.postData()].some(value=>value?.includes(canary)))leaks.push('request');
 });
 const sent=await page.request.post('/orientation/service/channelSend',{headers,
  data:{commandId,channelId:channel.id,expectedRev:channel.expectedRev,body:canary}});
 expect(sent.ok()).toBe(true);
 await page.goto('/orientation/dashboard');
 await page.getByRole('searchbox').fill(canary);
 const results=page.getByRole('region',{name:'Message search results'});
 await expect(results.getByRole('link',{name:canary,exact:true})).toBeVisible();

 await login(page,'maya@example.invalid');
 await page.goto('/orientation/dashboard');
 await expect(page.getByRole('heading',{name:'Not found'})).toBeVisible();
 await expect(page.getByRole('searchbox')).toHaveCount(0);
 await expect(page.locator('body')).not.toContainText(canary);
 await page.goto('/orientation/messages');
 await expect(page.locator('.comms-list a').first()).toBeVisible();
 await expect(page.getByRole('searchbox')).toHaveCount(0);
 await expect(page.locator('body')).not.toContainText(canary);

 await login(page,'owner@example.invalid');
 await page.goto('/orientation/admin');
 const download=page.waitForEvent('download');
 await page.getByRole('button',{name:'Download audit CSV'}).click();
 const file=await download;
 const csv=await readFile(await file.path(),'utf8');
 expect(csv).toContain(commandId);
 expect(csv).not.toContain(canary);
 expect(leaks).toEqual([]);
});

test('desktop counts, keyboard, scoped search and docked staff channel',async({page},info)=>{
 await page.setViewportSize({width:1440,height:900});
 await login(page);
 const initial=await cards(page);
 expect(initial.length).toBeGreaterThan(1);
 const cleanup:any[]=[];
 try{
 // Give one synthetic card a distinct status; exercise a real subset filter.
 for(const card of initial)for(const step of card.steps){
  const result=await page.request.post('/orientation/service/observe',{headers,data:{commandId:crypto.randomUUID(),assignmentId:card.id,step:step.key,level:card.id===initial[0].id?1:2}});
  expect(result.ok()).toBe(true);
  const {observation}=await result.json();cleanup.push({assignmentId:card.id,step:step.key,corrects:observation.id,level:step.level});
 }
 const scoped=await cards(page);
 const channels=await (await page.request.get('/orientation/service/channels')).json();
 const marker='Synthetic dashboard message '+info.project.name;
 const send=await page.request.post('/orientation/service/threadSend',{headers,data:{commandId:crypto.randomUUID(),assignmentId:scoped[0].id,body:marker}});
 expect(send.ok()).toBe(true);
 await page.goto('/orientation/dashboard');
 await expect(page.locator('.board-card')).toHaveCount(scoped.length);
 await expect(page.getByRole('navigation',{name:'Training'}).getByRole('link',{name:'Desktop dashboard'})).toBeVisible();
 const counts=page.getByRole('group',{name:'Board status counts'});
 const fix=counts.getByRole('button',{name:/Fix-it/});
 await expect(fix).toHaveText('1Fix-it');
 await fix.click();
 await expect(fix).toHaveAttribute('aria-pressed','true');
 await expect(page.locator('.board-card')).toHaveCount(1);
 await expect(page.locator('.board-card')).toHaveClass(/count-match/);
 await expect(page.locator('.board-card')).toHaveCSS('outline-style','solid');
 const dock=page.getByRole('complementary',{name:'Current staff channel'});
 await expect(dock.getByText('Staff only',{exact:true})).toBeVisible();
 await expect(dock.getByLabel('Message',{exact:true})).toBeVisible();
 await expect(dock.locator('.comms-list li')).toHaveCount(channels.channels.length);
 if(info.project.name==='1366'){
  const root=join(homedir(),'Work/od1/evidence/d7d');await mkdir(root,{recursive:true});
  await page.screenshot({path:join(root,'dashboard-1440.png')});
 }
 await fix.click();await expect(page.locator('.board-card')).toHaveCount(scoped.length);
 await expect(page.locator('.count-match')).toHaveCount(0);
 await page.keyboard.press('/');
 const search=page.getByRole('searchbox');await expect(search).toBeFocused();
 await page.keyboard.type('jk/');await expect(search).toHaveValue('jk/');await expect(search).toBeFocused();
 await search.fill(scoped[0].station.title);
 const matching=scoped.filter((c:any)=>`${c.person.name} ${c.station.title}`.toLowerCase().includes(scoped[0].station.title.toLowerCase()));
 await expect(page.locator('.board-card')).toHaveCount(matching.length);
 await search.fill(marker);await expect(page.getByRole('region',{name:'Message search results'}).getByRole('link',{name:marker,exact:true})).toBeVisible();
 await search.fill('');await search.blur();
 const links=page.locator('.board-card .card-link');
 await page.keyboard.press('j');await expect(links.nth(0)).toBeFocused();
 await page.keyboard.press('j');await expect(links.nth(1)).toBeFocused();
 await page.keyboard.press('k');await expect(links.nth(0)).toBeFocused();
 const href=await links.nth(0).getAttribute('href');await page.keyboard.press('Enter');
 await expect(page).toHaveURL(new RegExp(href!.replace('?', '\\?')+'$'));
 await expect(page.getByLabel('Practice step')).toBeVisible();
 }finally{
  for(const prior of cleanup){
   const result=await page.request.post('/orientation/service/observe',{headers,data:{...prior,commandId:crypto.randomUUID(),...(prior.level===null?{undo:true}:{})}});
   expect(result.ok()).toBe(true);
  }
 }
});

test('learner refused; unrelated trainer cannot discover or open trainees',async({page})=>{
 await page.setViewportSize({width:1440,height:900});
 await login(page);const visible=await cards(page);expect(visible.length).toBeGreaterThan(0);
 await login(page,'maya@example.invalid');await page.goto('/orientation/dashboard');
 await expect(page.getByRole('heading',{name:'Not found',exact:true})).toBeVisible();
 await login(page,'casey@example.invalid');const scoped=await cards(page);expect(scoped).toHaveLength(0);
 await page.goto('/orientation/dashboard');
 await expect(page.getByText('Opening board…',{exact:true})).toHaveCount(0);
 await expect(page.getByRole('button',{name:/^0\s*All cards$/})).toBeVisible();
 await expect(page.locator('.board-card')).toHaveCount(0);
 await expect(page.getByRole('link',{name:'Admin',exact:true})).toHaveCount(0);
 await page.getByRole('searchbox').fill(visible[0].person.name);
 await expect(page.locator('.board-card')).toHaveCount(0);
 await expect(page.locator('.dashboard')).not.toContainText(visible[0].person.name);
 await page.goto('/orientation/assignment?id='+visible[0].id);
 await expect(page.getByRole('heading',{name:'Not found',exact:true})).toBeVisible();
 expect((await page.request.get('/orientation/service/assignment?id='+visible[0].id)).status()).toBe(404);
 await login(page,'alex@example.invalid');await page.goto('/orientation/dashboard');
 await expect(page.getByRole('button',{name:new RegExp('^'+visible.length+'\\s*All cards$')})).toBeVisible();
 await expect(page.locator('.board-card')).toHaveCount(visible.length);
 await expect(page.getByRole('link',{name:'Admin',exact:true})).toHaveCount(0);
 await page.setViewportSize({width:1100,height:800});
 await expect(page.getByRole('link',{name:'Back to Today'})).toBeVisible();
 await expect(page.getByRole('searchbox')).not.toBeVisible();
 await expect(page.getByRole('link',{name:'Desktop dashboard'})).not.toBeVisible();
});

test('owner and leader reuse their board scope and capability-gated admin navigation',async({page})=>{
 await page.setViewportSize({width:1440,height:900});
 for(const email of ['owner@example.invalid','riley@example.invalid']){
  await login(page,email);const scoped=await cards(page);
  const {user}=await (await page.request.get('/orientation/service/state')).json();
  await page.goto('/orientation/dashboard');
  await expect(page.locator('.board-card')).toHaveCount(scoped.length);
  await expect(page.getByRole('group',{name:'Board status counts'}).getByRole('button',{name:/All cards/})).toHaveText(scoped.length+'All cards');
  const allowed=user.capabilities.some((c:string)=>c==='grants.admin'||c==='templates.publish');
  await expect(page.getByRole('navigation',{name:'Dashboard',exact:true}).getByRole('link',{name:'Admin',exact:true})).toHaveCount(allowed?1:0);
 }
});
