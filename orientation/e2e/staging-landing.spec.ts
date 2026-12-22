import {test,expect} from '@playwright/test';
import {expectAccessible,expectNoHorizontalOverflow} from './support/a11y';

// The staging role picker lists Casey, the course reviewer pinned to nothing,
// and passes the shared accessibility check at both widths.
test('the staging landing lists Casey and passes WCAG 2.2 AA',async({page})=>{
  await page.goto('/');
  const casey=page.locator('button[data-email="casey@example.invalid"]');
  await expect(casey).toContainText('Casey Learner');
  await expect(casey).toContainText('Course reviewer');
  await expectAccessible(page);
  await expectNoHorizontalOverflow(page);
  await casey.focus();
  await expect(casey).toBeFocused();
  await page.keyboard.press('Enter');
  await page.waitForURL('**/orientation/start');
  const state=await (await page.request.get('/orientation/service/state')).json();
  expect(state.user.email).toBe('casey@example.invalid');
});
