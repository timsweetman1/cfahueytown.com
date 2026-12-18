import {expect,type Page} from '@playwright/test';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {homedir} from 'node:os';
import {cards,assignment,headers} from './trainer-helpers';
export {login,headers} from './trainer-helpers';
export async function sharedCard(page:Page){
 for(const c of await cards(page)){const a=await assignment(page,c.id);if(a.staff.some((s:any)=>s.name==='Jo Trainer'))return a}
 throw Error('Missing synthetic shared card');
}
export async function get(page:Page,op:string){const r=await page.request.get('/orientation/service/'+op);expect(r.ok()).toBe(true);return r.json()}
export async function post(page:Page,op:string,data:object){const r=await page.request.post('/orientation/service/'+op,{headers,data:{...data,commandId:crypto.randomUUID()}});expect(r.ok()).toBe(true);return r.json()}
export async function shot(page:Page,file:string){const root=join(homedir(),'Work/od1/evidence/d7b');await mkdir(root,{recursive:true});await page.screenshot({path:join(root,file),fullPage:true})}
