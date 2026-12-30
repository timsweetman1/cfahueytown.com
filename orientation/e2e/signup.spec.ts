import {expect,test} from '@playwright/test';
import {expectAccessible,expectNoHorizontalOverflow} from './support/a11y';

test('a learner can request access from the sign-in page',async({page})=>{
  const applicant={name:'Robin Sample',email:'robin@example.invalid'};
  let submitted;
  await page.route('**/service/requestAccess',route=>{
    submitted=route.request().postDataJSON();
    return route.fulfill({json:{ok:true}});
  });
  await page.goto('/orientation/start');
  await page.getByRole('link',{name:'Sign up for orientation'}).click();
  await expect(page).toHaveURL(/\/orientation\/signup$/);
  await expectAccessible(page);
  await page.getByLabel('Full name').fill(applicant.name);
  await page.getByLabel('Email address').fill(applicant.email);
  await page.getByRole('button',{name:'Request access'}).click();
  await expect(page.getByRole('heading',{name:'Request received'})).toBeFocused();
  await expect(page.getByRole('status')).toContainText(applicant.email);
  expect(submitted).toEqual(applicant);
  await expectNoHorizontalOverflow(page);
});

test('a reviewer can open an alert link, sign in and approve the right person',async({page})=>{
  let signedIn=false;
  const request={id:'e2e-request',name:'Robin Sample',email:'robin@example.invalid',requestedAt:'2026-12-30T12:00:00Z'};
  let requests=[request];
  await page.route('**/service/state',route=>route.fulfill({json:{user:signedIn?
    {email:'reviewer@example.invalid',manager:true,capabilities:[],canReviewSignups:true}:null}}));
  await page.route('**/service/login',route=>{signedIn=true;return route.fulfill({json:{ok:true}})});
  await page.route('**/service/roster',route=>route.fulfill({json:{rows:[],total:1}}));
  await page.route('**/service/signupRequests',route=>route.fulfill({json:{requests}}));
  await page.route('**/service/reviewSignup',route=>{
    expect(route.request().postDataJSON()).toEqual({id:request.id,decision:'approve'});
    requests=[];
    return route.fulfill({json:{ok:true,status:'approved',delivery:'queued'}});
  });
  await page.goto('/orientation/records#requests');
  await expect(page.getByRole('heading',{name:'Sign in to review signup requests'})).toBeVisible();
  await page.getByLabel('Email address').fill('reviewer@example.invalid');
  await page.getByLabel('Password',{exact:true}).fill('Synthetic form input');
  await page.getByRole('button',{name:'Sign in'}).click();
  await expect(page).toHaveURL(/\/orientation\/records#requests$/);
  const region=page.getByRole('region',{name:'Signup requests'});
  await expect(region.getByRole('heading')).toBeFocused();
  await expectNoHorizontalOverflow(page);
  await region.getByRole('button',{name:'Approve '+request.email}).click();
  await expect(region.getByRole('status').filter({hasText:'Setup email queued'})).toBeVisible();
  await expect(region.getByText('No signup requests are waiting for approval.')).toBeVisible();
});
