import {test,expect} from '@playwright/test';
import {login,cards,shot} from './trainer-helpers';
test('staff Today, learner refusal, and unrelated trainer assignment isolation',async({page},info)=>{
 await login(page);await expect(page.getByRole('heading',{name:'Trainer Today'})).toBeVisible();
 await expect(page.locator('.today-list li')).toHaveCount(3);
 await expect(page.locator('.today-list')).toContainText('Maya Learner');
 await expect(page.locator('.dot').first()).toHaveAttribute('aria-label',/Level|Not yet seen/);
 await expect(page.getByRole('link',{name:'Learner records',exact:true})).toHaveCount(0);
 await shot(page,'today',info.project.name);const [card]=await cards(page);
 await login(page,'maya@example.invalid');
 for(const route of ['today','board']){await page.goto('/orientation/'+route);await expect(page.getByRole('heading',{name:'Not found'})).toBeVisible()}
 await login(page,'casey@example.invalid');await expect(page.getByText('No trainees assigned.')).toBeVisible();
 await page.goto('/orientation/assignment?id='+card.id);await expect(page.getByRole('heading',{name:'Not found'})).toBeVisible();
 expect((await page.request.get('/orientation/service/assignment?id='+card.id)).status()).toBe(404);
 await page.goto('/orientation/board');await expect(page.getByRole('heading',{name:'Station board'})).toBeVisible();
 await expect(page.locator('.board-card')).toHaveCount(0);await expect(page.locator('body')).not.toContainText('Maya Learner');
});
