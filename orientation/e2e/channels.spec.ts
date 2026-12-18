import {test,expect} from '@playwright/test';
import {login,sharedCard,get,post,shot} from './comms-helpers';
test('staff channel unread and access boundaries',async({page},info)=>{
 await login(page);const card=await sharedCard(page);const {channels}=await get(page,'channels');const channel=channels.find((c:any)=>c.station===card.station.id);
 await login(page,'jo@example.invalid');const prior=await get(page,'channel?channelId='+channel.id);
 await post(page,'channelRead',{channelId:channel.id,lastSeq:prior.channel.lastSeq,expectedRev:prior.channel.readRev});
 await login(page);await page.goto('/orientation/channel?id='+channel.id);
 const marker='Synthetic staff channel '+info.project.name;
 await page.getByLabel('Message',{exact:true}).fill(marker);await page.getByRole('button',{name:'Send message'}).click();await expect(page.getByLabel('Message',{exact:true})).toHaveValue('');
 await login(page,'jo@example.invalid');await page.goto('/orientation/channels');
 const row=page.locator('.comms-list li').filter({hasText:marker});await expect(row.getByLabel('1 unread messages')).toBeVisible();
 if(info.project.name==='1366')await shot(page,'channels-1366.png');
 await row.getByRole('link').click();await expect(page.getByText(marker,{exact:true})).toBeVisible();
 await expect.poll(async()=>(await get(page,'channel?channelId='+channel.id)).unread).toBe(0);
 await login(page,'maya@example.invalid');for(const path of ['channels','channel?id='+channel.id,'inbox','handoffs']){await page.goto('/orientation/'+path);await expect(page.getByRole('heading',{name:'Not found',exact:true})).toBeVisible()}
 expect((await page.request.get('/orientation/service/channel?channelId='+channel.id)).status()).toBe(403);
 await login(page,'casey@example.invalid');await page.goto('/orientation/thread?id='+card.id);await expect(page.getByRole('heading',{name:'Not found',exact:true})).toBeVisible();
 expect((await page.request.get('/orientation/service/thread?assignmentId='+card.id)).status()).toBe(404);
});
