import { expect, type Page } from '@playwright/test';

export async function login(page: Page, who: 'owner' | 'delegate' = 'owner') {
  await page.goto('/login');
  await page.locator('#login-email').fill(`e2e-admin-${who}@example.com`);
  await page.locator('#login-password').fill('e2e-test-password-123');
  const status = page.waitForResponse(response =>
    response.request().method() === 'GET' && response.url().endsWith('/clan/onboarding/status'));
  await page.locator('button[type="submit"]').click();
  const membership = await (await status).json();
  expect(membership.approved).toBe(true);
  expect(membership.clan_family_id).toMatch(/^[a-f0-9-]{36}$/);
  await expect(page).toHaveURL(url =>
    url.pathname === '/tree' && url.searchParams.get('family') === membership.clan_family_id);
}
