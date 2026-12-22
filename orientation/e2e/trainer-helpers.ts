import {expect,type Page} from '@playwright/test';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {homedir} from 'node:os';
export const headers={origin:'http://127.0.0.1:8796'};
export async function login(page:Page,email='alex@example.invalid'){
 const result=await page.request.post('/orientation/service/stagingLogin',{headers,data:{email}});
 expect(result.ok()).toBe(true);await page.goto('/orientation/start');
}
export async function assignment(page:Page,id:string){return (await (await page.request.get('/orientation/service/assignment?id='+id)).json()).assignment}
export async function cards(page:Page){return (await (await page.request.get('/orientation/service/board')).json()).cards}
export async function shot(page:Page,name:string,width:string){
 const root=join(homedir(),'Work/od1/evidence/d7a');await mkdir(root,{recursive:true});
 await page.screenshot({path:join(root,`${name}-${width}.png`),fullPage:true});
}
