import { expect, test } from '@playwright/test';

test.skip(!process.env.ONO_LIVE_E2E, 'set ONO_LIVE_E2E=1 for the opt-in public Signet smoke');

test('default runtime establishes public Signet quorum without an ad index', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText('QUORUM VERIFIED', { exact: true })).toBeVisible({ timeout: 45_000 });
  await expect(page.getByText('SIGNET', { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/0 \/ 0 SLOT BLOCKS VERIFIED/)).toBeVisible();

  await page.getByRole('button', { name: 'ADVERTISE' }).click();
  await expect(page.getByText('WAITING FOR QUORUM', { exact: true })).not.toBeVisible();
  await expect(page.getByText(/#324,000/)).toBeVisible();
});
