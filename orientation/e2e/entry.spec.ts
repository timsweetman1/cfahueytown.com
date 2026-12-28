import {expect,test} from '@playwright/test';
import {mkdir} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {expectAccessible,expectNoHorizontalOverflow} from './support/a11y';
import {login} from './trainer-helpers';

const evidence=join(homedir(),'Work/od1/evidence/onboarding');
test('entry explains setup before the form and distinguishes manager sign-in',async({page},info)=>{
  test.setTimeout(90000);
  await mkdir(evidence,{recursive:true});
  const sizes=info.project.name==='390'?[{width:320,height:568},{width:390,height:844}]:[{width:1366,height:768}];
  for(const size of sizes){
    await page.setViewportSize(size);
    for(const [path,title] of [['start','Sign in to orientation'],['records','Sign in to learner records'],['owner','Sign in to manager home']]){
      await page.goto('/orientation/'+path);
      await expect(page.getByRole('heading',{name:title})).toBeFocused();
      const note=page.locator('#entry-note');
      await expect(note).toHaveText(/setup email/);
      await expect(note).toBeInViewport({ratio:1});
      const field=page.getByLabel('Email address');
      const intro=(await note.boundingBox())!,input=(await field.boundingBox())!;
      expect(await note.evaluate(n=>Boolean(n.compareDocumentPosition(document.querySelector('input')!)&Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
      if(size.width<890)expect(input.y).toBeGreaterThanOrEqual(intro.y+intro.height);
      else expect(input.x).toBeGreaterThanOrEqual(intro.x+intro.width);
      await expectNoHorizontalOverflow(page);
      await page.screenshot({path:join(evidence,path+'-'+size.width+'.png')});
      await page.keyboard.press('Tab');await expect(field).toBeFocused();
      await page.keyboard.press('Tab');await expect(page.getByRole('button',{name:'Show password'})).toBeFocused();
      await page.keyboard.press('Enter');await expect(page.getByLabel('Password',{exact:true})).toHaveAttribute('type','text');
      await page.keyboard.press('Tab');await expect(page.getByLabel('Password',{exact:true})).toBeFocused();
      if(size.width!==390)await expectAccessible(page);
    }
  }
});
test('incomplete setup, local confirmation and return to sign-in',async({page})=>{
  await page.setViewportSize({width:320,height:568});
  await page.goto('/orientation/activate');
  await expect(page.getByText('Missing your setup link?')).toBeVisible();
  await page.goto('/orientation/activate#invite=synthetic-form-only');
  await expect(page.getByRole('heading',{name:'Create your password'})).toBeVisible();
  await expect(page.locator('#entry-note')).toBeInViewport();
  await expect(page).toHaveURL(/\/orientation\/activate$/);
  await expectNoHorizontalOverflow(page);
  await expectAccessible(page);
  let sends=0;page.on('request',r=>{if(r.url().endsWith('/service/activate'))sends++});
  await page.getByLabel('Email address').fill('sample@example.invalid');
  await page.getByLabel('New password',{exact:true}).fill('Synthetic entry only');
  await page.getByLabel('Confirm password').fill('Synthetic mismatch');
  await page.getByRole('button',{name:'Set password and open orientation'}).click();
  await expect(page.getByRole('alert')).toContainText('do not match');
  expect(sends).toBe(0);
  await page.getByRole('link',{name:'Already have a password? Sign in'}).click();
  await expect(page.getByRole('heading',{name:'Sign in to orientation'})).toBeFocused();
});
test('service outage is readable and retryable',async({page})=>{
  await page.route('**/service/state*',r=>r.fulfill({status:503,body:'Temporary outage'}),{times:1});
  await page.goto('/orientation/start');
  await expect(page.getByRole('alert')).toContainText('couldn’t open orientation');
  await page.getByRole('button',{name:'Try again'}).click();
  await expect(page.getByRole('heading',{name:'Sign in to orientation'})).toBeVisible();
});
test('manager home stays usable on narrow screens',async({page},info)=>{
  await mkdir(evidence,{recursive:true});
  await login(page,'owner@example.invalid');
  if(info.project.name==='390')await page.setViewportSize({width:320,height:568});
  await page.goto('/orientation/owner');
  await expect(page.getByRole('region',{name:'Recovery'})).toBeAttached();
  await expectNoHorizontalOverflow(page);
  await expectAccessible(page);
  await page.screenshot({path:join(evidence,'manager-'+page.viewportSize()!.width+'.png'),fullPage:false});
});
