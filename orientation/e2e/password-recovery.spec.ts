import {expect,test} from '@playwright/test';
import {expectAccessible,expectNoHorizontalOverflow} from './support/a11y';

for(const entry of [
  {path:'start',link:'Forgot your password?'},
  {path:'records#requests',link:'Set up or reset your password'},
  {path:'records',link:'Set up or reset your password'},
  {path:'owner',link:'Set up or reset your password'}
]){
  test(`request a private password link from ${entry.path} and return to sign in`,async({page})=>{
    const email='orientation-sample@example.invalid';
    await page.route('**/service/state*',route=>route.fulfill({json:{user:null}}));
    let submissions=0;
    await page.route('**/service/requestPasswordReset',route=>{
      expect(route.request().method()).toBe('POST');
      expect(route.request().postDataJSON()).toEqual({email});
      submissions++;
      return route.fulfill({json:{ok:true}});
    });
    await page.goto('/orientation/'+entry.path);
    await page.getByRole('link',{name:entry.link}).click();
    const manager=entry.path!=='start';
    await expect(page.getByRole('heading',{name:manager?'Set up or reset your manager password':'Set up or reset your password'})).toBeFocused();
    if(manager)await expect(page.locator('#entry-note')).toContainText('email address registered for your manager access');
    await page.getByLabel('Email address').fill(email);
    await page.getByRole('button',{name:'Email me a password link'}).click();
    await expect(page.getByRole('heading',{name:manager?'Check your manager email':'Check your email'})).toBeFocused();
    await expect(page.getByRole('status')).toContainText(`If ${email} belongs to an approved team member or designated manager`);
    expect(submissions).toBe(1);
    await expectNoHorizontalOverflow(page);
    await page.getByRole('link',{name:'Back to sign in'}).click();
    expect(new URL(page.url()).pathname+new URL(page.url()).hash).toBe('/orientation/'+entry.path);
  });
}

test('recovery page opens directly and recovers after a failed request',async({page})=>{
  await page.setViewportSize({width:320,height:568});
  await page.route('**/service/requestPasswordReset',route=>route.fulfill({json:{ok:true}}));
  await page.route('**/service/requestPasswordReset',route=>route.fulfill({status:503,json:{error:'Try again'}}),{times:1});
  await page.goto('/orientation/forgot-password');
  await expect(page.getByRole('heading',{name:'Set up or reset your password'})).toBeVisible();
  await expectAccessible(page);
  await page.getByLabel('Email address').fill('sample@example.invalid');
  const submit=page.getByRole('button',{name:'Email me a password link'});
  await submit.click();
  await expect(page.getByRole('alert')).toContainText('try again');
  await submit.click();
  await expect(page.getByRole('status')).toContainText('Your Chick-fil-A Hueytown orientation login');
  await expectNoHorizontalOverflow(page);
  await expectAccessible(page);
});
