import {expect,test} from '@playwright/test';
import {login} from './trainer-helpers';

test('both manager screens open the team preview independently of the personal assignment',async({page})=>{
  await login(page,'owner@example.invalid');
  await page.route('**/service/previewCourse',route=>route.fulfill({
    status:503,json:{error:'The Stories course is not available yet.'}
  }));
  const preview=page.getByRole('link',{name:'Preview team orientation',exact:true});
  await expect(preview).toHaveAttribute('href','/orientation/preview');
  await preview.click();
  await expect(page.getByRole('alert')).toHaveText('The Stories course is not available yet.');
  await page.getByRole('link',{name:'Manager home'}).click();
  await page.getByRole('link',{name:'Learner records',exact:true}).click();
  await expect(preview).toHaveAttribute('href','/orientation/preview');
  await preview.click();
  await expect(page.getByRole('heading',{name:'Team orientation preview'})).toBeVisible();
});

test('a guest can return to the preview from manager password help',async({page})=>{
  await page.goto('/orientation/preview');
  await expect(page.getByRole('heading',{name:'Sign in to preview team orientation'})).toBeVisible();
  await page.getByRole('link',{name:'Set up or reset your password'}).click();
  await expect(page.getByRole('link',{name:'Back to sign in'})).toHaveAttribute('href','/orientation/preview');
});

test('a learner cannot open the team preview from a bookmark',async({page})=>{
  await page.route('**/service/state*',route=>route.fulfill({
    json:{user:{email:'learner@example.invalid',manager:false,capabilities:['course.take']}}
  }));
  const requests:string[]=[];
  page.on('request',request=>{if(request.url().includes('/service/preview'))requests.push(request.url())});
  await page.goto('/orientation/preview');
  await expect(page.getByRole('heading',{name:'Manager access required.'})).toBeVisible();
  expect(requests).toEqual([]);
});
