import {test,expect} from '@playwright/test';
import {login,headers,shot} from './trainer-helpers';
test('board menus, ordering, keyboard, cross-context refresh and stale revision',async({page,browser},info)=>{
 await page.clock.install();
 await login(page);
 const board=await (await page.request.get('/orientation/service/board')).json();
 const lanes=board.lanes.filter((l:any)=>l.takesCards),target=lanes[0],other=lanes[1];
 for(const card of board.cards){
  const result=await page.request.post('/orientation/service/move',{headers,data:{commandId:crypto.randomUUID(),assignmentId:card.id,stage:target.id,expectedRev:card.rev}});
  expect(result.ok()).toBe(true);
 }
 await page.goto('/orientation/board');
 const chooseLane=async(id:string)=>{if(info.project.name==='390')await page.getByRole('combobox',{name:'Lane',exact:true}).selectOption(id)};
 await chooseLane(target.id);
 const lane=page.getByRole('region',{name:target.title,exact:true});
 await expect(lane.locator('.board-card')).toHaveCount(3);
 const first=lane.locator('.board-card').first(),firstHref=await first.locator('a').getAttribute('href');
 await first.getByRole('button',{name:/Down:/}).focus();
 await first.getByRole('button',{name:/Down:/}).press('Enter');
 await expect(lane.locator('.board-card').nth(1).locator('a')).toHaveAttribute('href',firstHref!);
 await lane.locator('.board-card').nth(1).getByRole('button',{name:/Up:/}).click();
 await expect(lane.locator('.board-card').first().locator('a')).toHaveAttribute('href',firstHref!);
 await first.getByRole('button',{name:'Move to…',exact:true}).focus();
 await first.getByRole('button',{name:'Move to…',exact:true}).press('Enter');
 await shot(page,'board',info.project.name);
 await first.getByRole('button',{name:other.title,exact:true}).press('Enter');
 await expect(lane.locator('.board-card')).toHaveCount(2);
 await chooseLane(other.id);
 await expect(page.getByRole('region',{name:other.title,exact:true}).locator('.board-card')).toHaveCount(1);
 const second=await browser.newContext();
 try{
  const result=await second.request.post('http://127.0.0.1:8796/orientation/service/stagingLogin',{headers,data:{email:'alex@example.invalid'}});expect(result.ok()).toBe(true);
  const current=await (await second.request.get('http://127.0.0.1:8796/orientation/service/board')).json();
  const card=current.cards.find((c:any)=>c.stage===other.id);
  await second.request.post('http://127.0.0.1:8796/orientation/service/move',{headers,data:{commandId:crypto.randomUUID(),assignmentId:card.id,stage:target.id,expectedRev:card.rev}});
  // Keep the displayed revision stale, then move through the real UI.
  const stale=page.getByRole('region',{name:other.title,exact:true}).locator('.board-card');
  await stale.getByRole('button',{name:'Move to…',exact:true}).click();
  await stale.getByRole('button',{name:target.title,exact:true}).click();
  await expect(page.getByText('Someone moved this first',{exact:true})).toBeVisible();
  await chooseLane(target.id);await expect(lane.locator('.board-card')).toHaveCount(3);
  const refreshed=await (await second.request.get('http://127.0.0.1:8796/orientation/service/board')).json();
  const updated=refreshed.cards.find((c:any)=>c.id===card.id);
  await second.request.post('http://127.0.0.1:8796/orientation/service/move',{headers,data:{commandId:crypto.randomUUID(),assignmentId:card.id,stage:other.id,expectedRev:updated.rev}});
  await page.clock.fastForward(15000);
  await expect(lane.locator('.board-card')).toHaveCount(2);
  let reads=0;
  await page.route('**/orientation/service/board',async route=>{reads++;await route.continue()});
  await page.evaluate(()=>Object.defineProperty(document,'hidden',{configurable:true,value:true}));
  await page.clock.fastForward(45000);expect(reads).toBe(0);
  await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:false});document.dispatchEvent(new Event('visibilitychange'))});
  await expect.poll(()=>reads).toBe(1);
 }finally{await second.close()}
});
